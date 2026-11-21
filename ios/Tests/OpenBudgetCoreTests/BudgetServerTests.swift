import Foundation
@testable import OpenBudgetCore
import Testing

@Test func budgetServerRefreshUsesOnlyItsProtectedOriginSession() async throws {
    let fixture = ServerFixture([
        .login(.init(
            path: "/auth/register", method: "POST",
            body: ["email": "fixture@example.test", "password": "fixture-password", "timezone": "UTC"]
        )),
        .account(token: "access.one"),
        .init(
            path: "/auth/refresh", method: "POST", cookie: "refresh_token=first",
            response: #"{"access_token":"access.two"}"#,
            headers: ["Set-Cookie": "refresh_token=next; Path=/api/v1/auth; HttpOnly"]
        ),
        .account(token: "access.two"),
        .init(path: "/auth/logout", method: "POST", cookie: "refresh_token=next", response: "", status: 204)
    ])
    let server = try BudgetServer(origin: " HTTPS://BUDGET.EXAMPLE.TEST:443/ ") { try await fixture.next($0) }
    #expect(server.origin.absoluteString == "https://budget.example.test")
    let connection = try await server.register(email: " fixture@example.test ", password: "fixture-password", timezone: "UTC")
    let saved = try JSONEncoder().encode(connection.session)
    #expect(!String(decoding: saved, as: UTF8.self).contains("access.one"))
    let restored = try JSONDecoder().decode(BudgetServer.Session.self, from: saved)

    let foreign = try BudgetServer(origin: "https://other.example.test") { _ in
        Issue.record("An account credential left its configured origin.")
        throw BudgetServer.Failure.invalidResponse
    }
    await #expect(throws: BudgetServer.Failure.wrongAccount) { try await foreign.refresh(restored) }
    await #expect(throws: BudgetServer.Failure.wrongAccount) { try await foreign.account(using: connection) }

    let fresh = try await server.refresh(restored)
    let account = try await server.account(using: fresh)
    #expect(account.etag == #""account-446-1""#)
    try await server.logout(fresh.session)
    #expect(await fixture.remaining == 0)
}

@Test func budgetServerRestrictsOriginsAndRejectsRedirect() async throws {
    for invalid in [
        "http://budget.example.test", "https://other@budget.example.test", "https://budget.example.test/path",
        "https://budget.example.test?foo", "https://budget.example.test#fragment", "https://budget.example.test:0"
    ] {
        #expect(throws: BudgetServer.Failure.invalidOrigin) {
            try BudgetServer(origin: invalid, allowLoopbackHTTP: true)
        }
    }
    #expect(throws: BudgetServer.Failure.invalidOrigin) { try BudgetServer(origin: "http://127.0.0.1:8088") }
    #if DEBUG
    #expect(try BudgetServer(origin: "http://127.0.0.1:8088", allowLoopbackHTTP: true).origin.port == 8088)
    #expect(try BudgetServer(origin: "http://[::1]:8088", allowLoopbackHTTP: true).origin.port == 8088)
    #endif
    let fixture = ServerFixture([
        .init(path: "/auth/login", method: "POST", response: "",
              headers: ["Location": "https://other.example.test"], status: 302)
    ])
    let server = try BudgetServer(origin: "https://budget.example.test") { try await fixture.next($0) }
    await #expect(throws: BudgetServer.Failure.http(status: 302, code: nil, message: nil)) {
        try await server.login(email: "fixture@example.test", password: "fixture-password")
    }
    #expect(await fixture.remaining == 0)
}

@Test func budgetServerBracketsFullDownloadAndAppliesOnlyCompleteChangeBatches() async throws {
    let category = Step.category(name: "Parks", parent: 7)
    let row = Step.record(amount: "9007199254740993.12")
    let oldRow = Step.record(id: 34, amount: "22.00")
    let firstPage = #"[{"kind":"categories","id":8,"position":"8","item":\#(Step.category(name: "Trails", parent: 7))}]"#
    let secondPage = #"[{"kind":"records","id":34,"position":null,"item":null}]"#
    let fixture = ServerFixture(
        [.login(), .account(token: "access.one")] +
        Step.snapshot(start: "4", end: "5", category: category, records: [row, oldRow]) +
        Step.snapshot(start: "5", end: "5", category: category, records: [row, oldRow]) +
        [
            .feed(cursor: "6", after: "5", more: true, changes: firstPage),
            .init(path: "/sync/changes", query: ["after": "6", "limit": "1000"],
                  token: "access.one", response: "", status: 503),
            .feed(cursor: "6", after: "5", more: true, changes: firstPage),
            .feed(cursor: "7", after: "6", changes: secondPage),
            .account(token: "access.one"),
            .feed(cursor: "7")
        ]
    )
    let server = try BudgetServer(origin: "https://budget.example.test") { try await fixture.next($0) }
    let connection = try await server.login(email: "fixture@example.test", password: "fixture-password")
    let snapshot = try await server.snapshot(using: connection)
    #expect(snapshot.cursor == "5")
    #expect(snapshot.categories[8]?.parentID == 7)
    #expect(snapshot.records[9_007_199_254_740_993]?.amount == "9007199254740993.12")
    #expect(snapshot.records.count == 2)
    await #expect(throws: BudgetServer.Failure.http(status: 503, code: nil, message: nil)) {
        try await server.update(snapshot, using: connection)
    }
    #expect(snapshot.cursor == "5")
    #expect(snapshot.categories[8]?.name == "Parks")
    let change = try await server.update(snapshot, using: connection)
    #expect(change.cursor == "7")
    #expect(change.records.count == 1)
    #expect(change.records[9_007_199_254_740_993]?.category.name == "Trails")
    #expect(await fixture.remaining == 0)
}

@Test func budgetServerReloadsWhenServerInvalidatesANewClientsCursor() async throws {
    let category = Step.category(name: "Parks", parent: 7)
    let fixture = ServerFixture(
        [.login(), .account(token: "access.one")] +
        Step.snapshot(start: "5", end: "5", category: category, records: [Step.record(amount: "22.00"), Step.record(id: 34, amount: "50.00")]) +
        [.init(path: "/sync/changes", query: ["after": "5", "limit": "1000"], token: "access.one", response: "", status: 409)] +
        Step.snapshot(start: "3", end: "3", category: category, records: [Step.record(amount: "24.00"), Step.record(id: 34, amount: "50.00")])
    )
    let server = try BudgetServer(origin: "https://budget.example.test") { try await fixture.next($0) }
    let connection = try await server.login(email: "fixture@example.test", password: "fixture-password")
    let snapshot = try await server.snapshot(using: connection)
    let updated = try await server.update(snapshot, using: connection)
    #expect(updated.cursor == "3")
    #expect(updated.records[9_007_199_254_740_993]?.amount == "24.00")
    #expect(await fixture.remaining == 0)
}

actor ServerFixture {
    private var queue: [Step]
    private var idempotency: [String: String] = [:]

    init(_ queue: [Step]) { self.queue = queue }

    var remaining: Int { queue.count }

    func next(_ request: URLRequest) throws -> (Data, HTTPURLResponse) {
        let url = try #require(request.url)
        guard let step = queue.first else {
            Issue.record("Unexpected request \(url.path)")
            throw BudgetServer.Failure.invalidResponse
        }
        queue.removeFirst()
        let components = try #require(URLComponents(url: url, resolvingAgainstBaseURL: false))
        #expect(components.path == "/api/v1" + step.path)
        #expect(request.httpMethod == step.method)
        let queryItems = components.queryItems ?? []
        #expect(queryItems.count == step.query.count)
        for item in queryItems {
            #expect(step.query[item.name] == item.value)
        }
        #expect(request.value(forHTTPHeaderField: "Authorization") == step.token.map { "Bearer \($0)" })
        #expect(request.value(forHTTPHeaderField: "Cookie") == step.cookie)
        #expect(request.value(forHTTPHeaderField: "If-Match") == step.etag)
        #expect(!request.httpShouldHandleCookies)
        if let body = step.body {
            #expect(try JSONDecoder().decode([String: String].self, from: #require(request.httpBody)) == body)
        }
        if let json = step.json {
            let expected = try #require(JSONSerialization.jsonObject(with: Data(json.utf8)) as? NSDictionary)
            let body = try #require(request.httpBody)
            let sent = try #require(JSONSerialization.jsonObject(with: body) as? NSDictionary)
            #expect(expected == sent)
        }
        if let operation = step.idempotency {
            let id = try #require(request.value(forHTTPHeaderField: "Idempotency-Key"))
            #expect(UUID(uuidString: id) != nil)
            if let prior = idempotency[operation] { #expect(prior == id) }
            idempotency[operation] = id
        }
        if step.disconnected { throw URLError(.notConnectedToInternet) }
        let response = try #require(HTTPURLResponse(
            url: url, statusCode: step.status, httpVersion: "HTTP/1.1", headerFields: step.headers
        ))
        return (Data(step.response.utf8), response)
    }
}

struct Step: Sendable {
    let path: String
    var method = "GET"
    var query: [String: String] = [:]
    var token: String?
    var cookie: String?
    var body: [String: String]?
    var json: String?
    var etag: String?
    var idempotency: String?
    var disconnected = false
    var response = ""
    var headers: [String: String] = [:]
    var status = 200

    static func login(_ request: Step = .init(path: "/auth/login", method: "POST")) -> Step {
        var step = request
        step.response = #"{"access_token":"access.one"}"#
        step.headers = ["Set-Cookie": "refresh_token=first; Path=/api/v1/auth; HttpOnly"]
        return step
    }

    static func account(token: String) -> Step {
        Step(path: "/account", token: token, response: """
            {"id":446,"email":"fixture@example.test","created_at":"2026-11-21T12:00:00Z","updated_at":"2026-11-21T12:00:00Z",
             "preferences":{"theme":"system","language":"en","date_format":"DD.MM.YYYY","timezone":"UTC","main_currency":"USD",
                           "record_sort":"occurred_on","record_sort_direction":"desc","category_sort":"manual","category_sort_direction":"asc"}}
            """, headers: ["ETag": #""account-446-1""#])
    }

    static func feed(cursor: String, after: String? = nil, more: Bool = false, changes: String = "[]", token: String = "access.one") -> Step {
        Step(path: "/sync/changes", query: after.map { ["after": $0, "limit": "1000"] } ?? [:],
             token: token, response: """
             {"cursor":"\(cursor)","has_more":\(more),"record_order_revision":"record-order","category_order_revision":"category-order","changes":\(changes)}
             """)
    }

    static func category(name: String, parent: Int? = nil, children: String = "[]") -> String {
        let id = parent == nil ? 7 : 8
        return """
            {"id":\(id),"parent_id":\(parent.map(String.init) ?? "null"),"name":"\(name)","record_type":"expense","children":\(children),
            "etag":"category-\(id)","position":"\(id)","created_at":"2026-11-21T12:00:00Z","updated_at":"2026-11-21T12:00:00Z"}
            """
    }

    static func record(id: Int64 = 9_007_199_254_740_993, amount: String, categoryID: Int = 8, currency: String = "EUR", etag: String? = nil) -> String {
        let rate = currency == "USD" ? "1" : ""
        let date = currency == "USD" ? "2026-11-21" : ""
        let source = currency == "USD" ? "identity" : "unavailable"
        let converted = currency == "USD" ? amount : "0.00"
        let status = currency == "USD" ? "" : #", "status":"missing""#
        return """
        {"id":\(id),"category":{"id":\(categoryID),"name":"Parks"},"record_type":"expense","occurred_on":"2026-11-21",
         "amount":"\(amount)","currency":"\(currency)","description":null,"position":"1","etag":"\(etag ?? "record-\(id)")",
         "created_at":"2026-11-21T12:00:00Z","updated_at":"2026-11-21T12:00:00Z",
         "conversion":{"source_currency":"\(currency)","source_amount":"\(amount)","source_precision":2,"target_currency":"USD",
                       "rate":"\(rate)","requested_date":"2026-11-21","effective_date":"\(date)","source":"\(source)","converted_amount":"\(converted)"\(status)}}
        """
    }

    static func snapshot(start: String, end: String, category: String, records: [String]) -> [Step] {
        let expense = Step.category(name: "Outdoors", children: "[\(category)]")
        let recordQuery = ["record_type": "all", "sort": "occurred_on", "direction": "desc", "limit": "1000"]
        return [
            .feed(cursor: start),
            .account(token: "access.one"),
            .init(path: "/categories", query: ["record_type": "income", "sort": "manual", "direction": "asc"],
                  token: "access.one", response: #"{"items":[],"order_revision":"category-order"}"#),
            .init(path: "/categories", query: ["record_type": "expense", "sort": "manual", "direction": "asc"],
                  token: "access.one", response: #"{"items":[\#(expense)],"order_revision":"category-order"}"#),
            .init(path: "/records", query: recordQuery, token: "access.one",
                  response: #"{"items":[\#(records[0])],"next_cursor":"opaque+query&value=1","order_revision":"record-order"}"#),
            .init(path: "/records", query: recordQuery.merging(["cursor": "opaque+query&value=1"]) { $1 },
                  token: "access.one", response: #"{"items":[\#(records[1])],"next_cursor":null,"order_revision":"record-order"}"#),
            .feed(cursor: end)
        ]
    }
}
