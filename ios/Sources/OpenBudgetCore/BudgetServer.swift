import Foundation

public struct BudgetServer: Sendable {
    public enum Failure: LocalizedError, Equatable, Sendable {
        case invalidOrigin
        case wrongAccount
        case invalidResponse
        case cursorUnavailable
        case snapshotChanged
        case http(status: Int, code: String?, message: String?)

        public var errorDescription: String? {
            switch self {
            case .invalidOrigin: "Enter an HTTPS server origin."
            case .wrongAccount: "Sign in again with the account that owns this budget."
            case .invalidResponse: "The server returned an invalid response."
            case .cursorUnavailable: "The saved sync cursor is no longer available."
            case .snapshotChanged: "The budget changed while it was downloading. Try again."
            case let .http(status, _, message): message ?? "The server returned HTTP \(status)."
            }
        }
    }

    /// Persist the session in protected storage and serialize refreshes for each account.
    public struct Session: Codable, Sendable {
        public let origin: URL
        public let accountID: Int64
        fileprivate let refreshToken: String
    }

    public struct Connection: Sendable {
        public let session: Session
        fileprivate let accessToken: String
    }

    public struct Account: Codable, Equatable, Sendable {
        public let id: Int64
        public let email: String
        public let preferences: Preferences
        public let createdAt: String
        public let updatedAt: String
        public fileprivate(set) var etag: String?

        enum CodingKeys: String, CodingKey {
            case id, email, preferences, etag
            case createdAt = "created_at", updatedAt = "updated_at"
        }
    }

    public struct Preferences: Codable, Equatable, Sendable {
        public let theme: String
        public let language: String
        public let dateFormat: String
        public let timezone: String
        public let mainCurrency: String
        public let recordSort: String
        public let recordSortDirection: String
        public let categorySort: String
        public let categorySortDirection: String

        enum CodingKeys: String, CodingKey {
            case theme, language, timezone
            case dateFormat = "date_format", mainCurrency = "main_currency"
            case recordSort = "record_sort", recordSortDirection = "record_sort_direction"
            case categorySort = "category_sort", categorySortDirection = "category_sort_direction"
        }
    }

    public enum Kind: String, Codable, CaseIterable, Sendable {
        case income, expense
    }

    public struct Category: Codable, Equatable, Sendable {
        public let id: Int64
        public let parentID: Int64?
        public let name: String
        public let kind: Kind
        public let createdAt: String
        public let updatedAt: String
        public let etag: String
        public let position: String?

        enum CodingKeys: String, CodingKey {
            case id, name, etag, position
            case parentID = "parent_id", kind = "record_type"
            case createdAt = "created_at", updatedAt = "updated_at"
        }
    }

    public struct CategorySummary: Codable, Equatable, Sendable {
        public let id: Int64
        public let name: String
    }

    public struct Conversion: Codable, Equatable, Sendable {
        public let sourceCurrency: String
        public let sourceAmount: String
        public let sourcePrecision: Int
        public let targetCurrency: String
        public let rate: String
        public let requestedDate: String
        public let effectiveDate: String
        public let source: String
        public let status: String?
        public let convertedAmount: String

        enum CodingKeys: String, CodingKey {
            case rate, source, status
            case sourceCurrency = "source_currency", sourceAmount = "source_amount"
            case sourcePrecision = "source_precision", targetCurrency = "target_currency"
            case requestedDate = "requested_date", effectiveDate = "effective_date"
            case convertedAmount = "converted_amount"
        }
    }

    public struct Record: Codable, Equatable, Sendable {
        public let id: Int64
        public fileprivate(set) var category: CategorySummary
        public let kind: Kind
        public let occurredOn: String
        public let amount: String
        public let currency: String
        public let description: String?
        public let conversion: Conversion
        public let createdAt: String
        public let updatedAt: String
        public let etag: String
        public let position: String?

        enum CodingKeys: String, CodingKey {
            case id, category, amount, currency, description, conversion, etag, position
            case kind = "record_type", occurredOn = "occurred_on"
            case createdAt = "created_at", updatedAt = "updated_at"
        }
    }

    public enum Change: Equatable, Sendable {
        case record(Record)
        case category(Category)
        case recordDeletion(Int64)
        case categoryDeletion(Int64)
    }

    public struct ChangeBatch: Equatable, Sendable {
        public let cursor: String
        public let recordOrderRevision: String
        public let categoryOrderRevision: String
        public let changes: [Change]
    }

    public struct Snapshot: Codable, Equatable, Sendable {
        public let origin: URL
        public let account: Account
        public let categories: [Int64: Category]
        public let records: [Int64: Record]
        public let cursor: String?
        public let recordOrderRevision: String
        public let categoryOrderRevision: String
    }

    typealias Transport = @Sendable (URLRequest) async throws -> (Data, HTTPURLResponse)

    public let origin: URL
    private let send: Transport

    public init(origin: String, allowLoopbackHTTP: Bool = false) throws {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.httpShouldSetCookies = false
        configuration.httpCookieStorage = nil
        configuration.urlCredentialStorage = nil
        configuration.urlCache = nil
        configuration.requestCachePolicy = .reloadIgnoringLocalCacheData
        configuration.timeoutIntervalForRequest = 8
        let transport = URLSession(configuration: configuration, delegate: RejectRedirects(), delegateQueue: nil)
        try self.init(origin: origin, allowLoopbackHTTP: allowLoopbackHTTP) { request in
            let (body, response) = try await transport.data(for: request)
            guard let http = response as? HTTPURLResponse else { throw Failure.invalidResponse }
            return (body, http)
        }
    }

    init(origin: String, allowLoopbackHTTP: Bool = false, send: @escaping Transport) throws {
        self.origin = try Self.normalize(origin, allowLoopbackHTTP: allowLoopbackHTTP)
        self.send = send
    }

    public func login(email: String, password: String) async throws -> Connection {
        try await beginSession(path: "/auth/login", fields: ["email": email, "password": password])
    }

    public func register(
        email: String, password: String, timezone: String = TimeZone.current.identifier
    ) async throws -> Connection {
        try await beginSession(path: "/auth/register", fields: [
            "email": email, "password": password, "timezone": timezone
        ])
    }

    /// Commit the returned refresh session before making further requests. The prior token is single-use.
    public func refresh(_ session: Session) async throws -> Connection {
        let headers = try cookieHeaders(session)
        let (access, refresh) = try await tokens(path: "/auth/refresh", headers: headers)
        return Connection(
            session: Session(origin: origin, accountID: session.accountID, refreshToken: refresh),
            accessToken: access
        )
    }

    public func logout(_ session: Session) async throws {
        let headers = try cookieHeaders(session)
        _ = try await request("/auth/logout", method: "POST", headers: headers)
    }

    public func account(using connection: Connection) async throws -> Account {
        let headers = try authorization(connection)
        let account = try await readAccount(headers)
        guard account.id == connection.session.accountID else { throw Failure.wrongAccount }
        return account
    }

    /// Retrieve a full snapshot only when its pages share a single server revision.
    public func snapshot(using connection: Connection) async throws -> Snapshot {
        let headers = try authorization(connection)
        for _ in 0..<3 {
            do {
                let head = try await currentHead(headers)
                let account = try await account(using: connection)
                let (categories, categoryOrder) = try await categoryTrees(headers)
                let (records, recordOrder) = try await recordPages(headers)
                if let head {
                    guard let end = try await currentHead(headers), head.cursor == end.cursor,
                          head.recordOrderRevision == recordOrder, head.categoryOrderRevision == categoryOrder
                    else { throw Failure.snapshotChanged }
                } else {
                    // Older servers can only provide page revisions and account revalidation.
                    guard try await self.account(using: connection).etag == account.etag else {
                        throw Failure.snapshotChanged
                    }
                }
                return try makeSnapshot(account: account, categories: categories, records: records,
                                        cursor: head?.cursor, recordOrder: recordOrder, categoryOrder: categoryOrder)
            } catch Failure.snapshotChanged {
                continue
            }
        }
        throw Failure.snapshotChanged
    }

    /// Drain all pages before returning a batch that can be persisted with its cursor.
    public func changes(since cursor: String, using connection: Connection) async throws -> ChangeBatch {
        let headers = try authorization(connection)
        guard let revision = Self.revision(cursor) else { throw Failure.cursorUnavailable }
        var next = cursor
        var prior = revision
        var pending: [Change] = []
        while true {
            let page: FeedPage
            do {
                let query = [URLQueryItem(name: "after", value: next), URLQueryItem(name: "limit", value: "1000")]
                page = try await get("/sync/changes", query: query, headers: headers)
            } catch Failure.http(let status, _, _) where status == 404 || status == 409 {
                throw Failure.cursorUnavailable
            }
            guard let current = Self.revision(page.cursor), current >= prior,
                  current > prior || (!page.hasMore && page.changes.isEmpty),
                  !page.hasMore || !page.changes.isEmpty else { throw Failure.invalidResponse }
            pending.append(contentsOf: page.changes.map(\.value))
            if !page.hasMore {
                return ChangeBatch(cursor: page.cursor, recordOrderRevision: page.recordOrderRevision,
                                   categoryOrderRevision: page.categoryOrderRevision, changes: pending)
            }
            next = page.cursor
            prior = current
        }
    }

    /// Refresh a linked cache without changing the prior snapshot when a page fails.
    public func update(_ previous: Snapshot, using connection: Connection) async throws -> Snapshot {
        guard previous.origin == origin, previous.account.id == connection.session.accountID else {
            throw Failure.wrongAccount
        }
        let headers = try authorization(connection)
        guard let cursor = previous.cursor else { return try await snapshot(using: connection) }
        for _ in 0..<3 {
            do {
                let batch = try await changes(since: cursor, using: connection)
                let account = try await account(using: connection)
                guard let head = try await currentHead(headers) else { throw Failure.cursorUnavailable }
                guard head.cursor == batch.cursor,
                      head.recordOrderRevision == batch.recordOrderRevision,
                      head.categoryOrderRevision == batch.categoryOrderRevision
                else { throw Failure.snapshotChanged }
                var categories = previous.categories
                var records = previous.records
                for change in batch.changes {
                    switch change {
                    case let .category(row): categories[row.id] = row
                    case let .record(row): records[row.id] = row
                    case let .categoryDeletion(id): categories[id] = nil
                    case let .recordDeletion(id): records[id] = nil
                    }
                }
                return try makeSnapshot(account: account, categories: categories, records: records,
                                        cursor: batch.cursor, recordOrder: batch.recordOrderRevision,
                                        categoryOrder: batch.categoryOrderRevision)
            } catch Failure.cursorUnavailable {
                return try await snapshot(using: connection)
            } catch Failure.snapshotChanged {
                continue
            }
        }
        throw Failure.snapshotChanged
    }

    func write(_ mutation: BudgetWireMutation, using connection: Connection) async throws -> BudgetWriteReceipt {
        var headers = try authorization(connection)
        if let key = mutation.key { headers["Idempotency-Key"] = key.uuidString }
        if let tag = mutation.etag { headers["If-Match"] = tag }
        let (body, response) = try await request(mutation.path, method: mutation.method,
                                                query: mutation.query.sorted { $0.key < $1.key }
                                                    .map { URLQueryItem(name: $0.key, value: $0.value) },
                                                data: mutation.body, headers: headers)
        switch mutation.result {
        case .category:
            return .category(try decode(Category.self, from: body))
        case .categoryMove:
            let move = try decode(CategoryMoveReply.self, from: body)
            return .categoryMove(move.category, order: move.orderRevision)
        case .record:
            return .record(try decode(Record.self, from: body))
        case .recordMove:
            let move = try decode(RecordMoveReply.self, from: body)
            return .recordMove(move.record, order: move.orderRevision)
        case .account:
            var account = try decode(Account.self, from: body)
            guard account.id == connection.session.accountID,
                  let etag = response.value(forHTTPHeaderField: "ETag"), !etag.isEmpty
            else { throw Failure.invalidResponse }
            account.etag = etag
            let sessionsRevoked = response.value(forHTTPHeaderField: "X-Session-Revoked") == "true"
            return .account(account, sessionsRevoked: sessionsRevoked)
        case .none:
            return .none
        }
    }
}

struct BudgetWireMutation: Codable, Equatable, Sendable {
    enum Result: String, Codable, Sendable { case category, categoryMove, record, recordMove, account, none }

    let method: String
    let path: String
    var query: [String: String] = [:]
    var body: Data? = nil
    var key: UUID? = nil
    var etag: String? = nil
    var result: Result = .none
}

enum BudgetWriteReceipt: Sendable {
    case category(BudgetServer.Category)
    case categoryMove(BudgetServer.Category, order: String)
    case record(BudgetServer.Record)
    case recordMove(BudgetServer.Record, order: String)
    case account(BudgetServer.Account, sessionsRevoked: Bool)
    case none

    var etag: String? {
        switch self {
        case let .category(row), let .categoryMove(row, _): row.etag
        case let .record(row), let .recordMove(row, _): row.etag
        case let .account(account, _): account.etag
        case .none: nil
        }
    }
}

private extension BudgetServer {
    struct CategoryMoveReply: Decodable {
        let category: Category
        let orderRevision: String

        enum CodingKeys: String, CodingKey { case category, orderRevision = "order_revision" }
    }

    struct RecordMoveReply: Decodable {
        let record: Record
        let orderRevision: String

        enum CodingKeys: String, CodingKey { case record, orderRevision = "order_revision" }
    }

    struct TokenPayload: Decodable {
        let accessToken: String

        enum CodingKeys: String, CodingKey { case accessToken = "access_token" }
    }

    struct ErrorPayload: Decodable {
        struct Details: Decodable {
            let code: String
            let message: String
        }

        let error: Details
    }

    struct CategoryNode: Decodable {
        let category: Category
        let children: [CategoryNode]

        enum CodingKeys: String, CodingKey { case children }

        init(from decoder: Decoder) throws {
            category = try Category(from: decoder)
            children = try decoder.container(keyedBy: CodingKeys.self)
                .decodeIfPresent([CategoryNode].self, forKey: .children) ?? []
        }

        func collect(into categories: inout [Int64: Category]) throws {
            guard categories.updateValue(category, forKey: category.id) == nil else {
                throw Failure.snapshotChanged
            }
            for child in children {
                try child.collect(into: &categories)
            }
        }
    }

    struct CategoryPage: Decodable {
        let items: [CategoryNode]
        let orderRevision: String

        enum CodingKeys: String, CodingKey { case items, orderRevision = "order_revision" }
    }

    struct RecordPage: Decodable {
        let items: [Record]
        let nextCursor: String?
        let orderRevision: String

        enum CodingKeys: String, CodingKey {
            case items, nextCursor = "next_cursor", orderRevision = "order_revision"
        }

        init(from decoder: Decoder) throws {
            let fields = try decoder.container(keyedBy: CodingKeys.self)
            items = try fields.decode([Record].self, forKey: .items)
            orderRevision = try fields.decode(String.self, forKey: .orderRevision)
            guard fields.contains(.nextCursor) else { throw Failure.invalidResponse }
            nextCursor = try fields.decodeIfPresent(String.self, forKey: .nextCursor)
        }
    }

    struct FeedPage: Decodable {
        let cursor: String
        let hasMore: Bool
        let recordOrderRevision: String
        let categoryOrderRevision: String
        let changes: [FeedChange]

        enum CodingKeys: String, CodingKey {
            case cursor, changes, hasMore = "has_more"
            case recordOrderRevision = "record_order_revision", categoryOrderRevision = "category_order_revision"
        }
    }

    struct FeedChange: Decodable {
        let value: Change

        enum CodingKeys: String, CodingKey { case kind, id, item }
        enum Kind: String, Decodable { case records, categories }

        init(from decoder: Decoder) throws {
            let fields = try decoder.container(keyedBy: CodingKeys.self)
            let id = try fields.decode(Int64.self, forKey: .id)
            guard id > 0, fields.contains(.item) else { throw Failure.invalidResponse }
            let present = try !fields.decodeNil(forKey: .item)
            switch try fields.decode(Kind.self, forKey: .kind) {
            case .records where present:
                let row = try fields.decode(Record.self, forKey: .item)
                guard row.id == id else { throw Failure.invalidResponse }
                value = .record(row)
            case .categories where present:
                let row = try fields.decode(Category.self, forKey: .item)
                guard row.id == id else { throw Failure.invalidResponse }
                value = .category(row)
            case .records:
                value = .recordDeletion(id)
            case .categories:
                value = .categoryDeletion(id)
            }
        }
    }

    final class RejectRedirects: NSObject, URLSessionTaskDelegate {
        func urlSession(
            _ session: URLSession,
            task: URLSessionTask,
            willPerformHTTPRedirection response: HTTPURLResponse,
            newRequest request: URLRequest,
            completionHandler: @escaping (URLRequest?) -> Void
        ) {
            completionHandler(nil)
        }
    }

    static func normalize(_ raw: String, allowLoopbackHTTP: Bool) throws -> URL {
        guard var parts = URLComponents(string: raw.trimmingCharacters(in: .whitespacesAndNewlines)),
              let scheme = parts.scheme?.lowercased(), let host = parts.host?.lowercased(), !host.isEmpty,
              ["", "/"].contains(parts.percentEncodedPath), parts.user == nil, parts.password == nil,
              parts.query == nil, parts.fragment == nil,
              parts.port.map({ (1...65_535).contains($0) }) ?? true
        else { throw Failure.invalidOrigin }

        #if DEBUG
        let debugHTTP = allowLoopbackHTTP && scheme == "http" && ["localhost", "127.0.0.1", "[::1]", "::1"].contains(host)
        #else
        let debugHTTP = false
        #endif
        guard scheme == "https" || debugHTTP else { throw Failure.invalidOrigin }
        parts.scheme = scheme
        parts.host = host
        parts.path = ""
        if (scheme == "https" && parts.port == 443) || (scheme == "http" && parts.port == 80) {
            parts.port = nil
        }
        guard let url = parts.url else { throw Failure.invalidOrigin }
        return url
    }

    static func revision(_ raw: String) -> Int64? {
        guard let value = Int64(raw), value >= 0, raw == String(value) else { return nil }
        return value
    }

    static func safeToken(_ raw: String, extra: String = "") -> Bool {
        let allowed = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_" + extra
        return !raw.isEmpty && raw.utf8.allSatisfy { allowed.utf8.contains($0) }
    }

    func authorization(_ connection: Connection) throws -> [String: String] {
        guard connection.session.origin == origin, connection.session.accountID > 0 else { throw Failure.wrongAccount }
        return ["Authorization": "Bearer \(connection.accessToken)"]
    }

    func cookieHeaders(_ session: Session) throws -> [String: String] {
        guard session.origin == origin, session.accountID > 0, Self.safeToken(session.refreshToken) else {
            throw Failure.wrongAccount
        }
        return ["Cookie": "refresh_token=\(session.refreshToken)"]
    }

    func beginSession(path: String, fields: [String: String]) async throws -> Connection {
        var fields = fields
        fields["email"] = fields["email"]?.trimmingCharacters(in: .whitespacesAndNewlines)
        let (access, refresh) = try await tokens(path: path, data: JSONEncoder().encode(fields))
        let account = try await readAccount(["Authorization": "Bearer \(access)"])
        return Connection(
            session: Session(origin: origin, accountID: account.id, refreshToken: refresh),
            accessToken: access
        )
    }

    func tokens(path: String, data: Data? = nil, headers: [String: String] = [:]) async throws -> (String, String) {
        let (payload, response) = try await request(path, method: "POST", data: data, headers: headers)
        let access = try decode(TokenPayload.self, from: payload).accessToken
        guard Self.safeToken(access, extra: "."),
              let cookie = response.value(forHTTPHeaderField: "Set-Cookie"),
              let refresh = HTTPCookie.cookies(withResponseHeaderFields: ["Set-Cookie": cookie], for: origin)
                .first(where: { $0.name == "refresh_token" && $0.path == "/api/v1/auth" }),
              Self.safeToken(refresh.value)
        else { throw Failure.invalidResponse }
        return (access, refresh.value)
    }

    func readAccount(_ headers: [String: String]) async throws -> Account {
        let (payload, response) = try await request("/account", headers: headers)
        var account = try decode(Account.self, from: payload)
        guard account.id > 0, let tag = response.value(forHTTPHeaderField: "ETag"), !tag.isEmpty else {
            throw Failure.invalidResponse
        }
        account.etag = tag
        return account
    }

    func currentHead(_ headers: [String: String]) async throws -> FeedPage? {
        do {
            let page: FeedPage = try await get("/sync/changes", headers: headers)
            guard Self.revision(page.cursor) != nil, !page.hasMore, page.changes.isEmpty else {
                throw Failure.invalidResponse
            }
            return page
        } catch Failure.http(status: 404, code: _, message: _) {
            return nil
        }
    }

    func categoryTrees(_ headers: [String: String]) async throws -> ([Int64: Category], String) {
        var categories: [Int64: Category] = [:]
        var revision: String?
        for kind in Kind.allCases {
            let query = [URLQueryItem(name: "record_type", value: kind.rawValue),
                         URLQueryItem(name: "sort", value: "manual"), URLQueryItem(name: "direction", value: "asc")]
            let page: CategoryPage = try await get("/categories", query: query, headers: headers)
            guard revision == nil || revision == page.orderRevision else { throw Failure.snapshotChanged }
            revision = page.orderRevision
            for node in page.items {
                try node.collect(into: &categories)
            }
        }
        guard let revision else { throw Failure.invalidResponse }
        return (categories, revision)
    }

    func recordPages(_ headers: [String: String]) async throws -> ([Int64: Record], String) {
        let parameters = [URLQueryItem(name: "record_type", value: "all"),
                          URLQueryItem(name: "sort", value: "occurred_on"),
                          URLQueryItem(name: "direction", value: "desc"),
                          URLQueryItem(name: "limit", value: "1000")]
        var records: [Int64: Record] = [:]
        var revision: String?
        var next: String?
        var seen: Set<String> = []
        repeat {
            var query = parameters
            if let next { query.append(URLQueryItem(name: "cursor", value: next)) }
            let page: RecordPage
            do {
                page = try await get("/records", query: query, headers: headers)
            } catch Failure.http(let status, _, _) where next != nil && status == 400 {
                throw Failure.snapshotChanged
            }
            guard revision == nil || revision == page.orderRevision else { throw Failure.snapshotChanged }
            revision = page.orderRevision
            for record in page.items {
                guard records.updateValue(record, forKey: record.id) == nil else { throw Failure.snapshotChanged }
            }
            next = page.nextCursor
            if let next, next.isEmpty || !seen.insert(next).inserted { throw Failure.invalidResponse }
        } while next != nil
        guard let revision else { throw Failure.invalidResponse }
        return (records, revision)
    }

    func makeSnapshot(
        account: Account, categories: [Int64: Category], records: [Int64: Record],
        cursor: String?, recordOrder: String, categoryOrder: String
    ) throws -> Snapshot {
        let validCategories = categories.values.allSatisfy { validCategoryChain($0, categories: categories) }
        guard validCategories, !recordOrder.isEmpty, !categoryOrder.isEmpty else { throw Failure.invalidResponse }
        let records = try records.mapValues { row -> Record in
            guard let category = categories[row.category.id], category.kind == row.kind,
                  row.id > 0, row.currency == row.conversion.sourceCurrency,
                  row.conversion.targetCurrency == account.preferences.mainCurrency
            else { throw Failure.snapshotChanged }
            var record = row
            // Category changes can carry a rename without changing any record revisions.
            record.category = CategorySummary(id: category.id, name: category.name)
            return record
        }
        return Snapshot(origin: origin, account: account, categories: categories, records: records, cursor: cursor,
                        recordOrderRevision: recordOrder, categoryOrderRevision: categoryOrder)
    }

    func validCategoryChain(_ category: Category, categories: [Int64: Category]) -> Bool {
        guard category.id > 0 else { return false }
        var current = category
        for _ in 1...5 {
            guard let parentID = current.parentID else { return true }
            guard let parent = categories[parentID], parent.kind == category.kind else { return false }
            current = parent
        }
        return false
    }

    func get<T: Decodable>(
        _ path: String, query: [URLQueryItem] = [], headers: [String: String]
    ) async throws -> T {
        let (payload, _) = try await request(path, query: query, headers: headers)
        return try decode(T.self, from: payload)
    }

    func decode<T: Decodable>(_ type: T.Type, from payload: Data) throws -> T {
        do {
            return try JSONDecoder().decode(type, from: payload)
        } catch {
            throw Failure.invalidResponse
        }
    }

    func request(
        _ path: String, method: String = "GET", query: [URLQueryItem] = [],
        data: Data? = nil, headers: [String: String]
    ) async throws -> (Data, HTTPURLResponse) {
        guard var components = URLComponents(url: origin, resolvingAgainstBaseURL: false) else {
            throw Failure.invalidOrigin
        }
        components.path = "/api/v1" + path
        components.queryItems = query.isEmpty ? nil : query
        // Protect opaque cursors when the server decodes query parameters using form rules.
        if let encodedQuery = components.percentEncodedQuery {
            components.percentEncodedQuery = encodedQuery.replacingOccurrences(of: "+", with: "%2B")
        }
        guard let url = components.url else { throw Failure.invalidOrigin }
        var request = URLRequest(url: url)
        request.httpMethod = method
        request.httpBody = data
        request.httpShouldHandleCookies = false
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        if data != nil { request.setValue("application/json", forHTTPHeaderField: "Content-Type") }
        for (key, value) in headers {
            request.setValue(value, forHTTPHeaderField: key)
        }
        let (payload, response) = try await send(request)
        guard response.url == request.url, payload.count <= 32 * 1024 * 1024 else { throw Failure.invalidResponse }
        guard (200..<300).contains(response.statusCode) else {
            let error = try? JSONDecoder().decode(ErrorPayload.self, from: payload).error
            throw Failure.http(status: response.statusCode, code: error?.code, message: error?.message)
        }
        return (payload, response)
    }
}
