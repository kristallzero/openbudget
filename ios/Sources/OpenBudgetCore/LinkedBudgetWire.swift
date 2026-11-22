import CryptoKit
import Foundation

extension BudgetLink {
    func prepare(_ pending: BudgetPendingEdit) throws -> BudgetWireMutation {
        let key = pending.id
        let tag = pending.etag
        switch pending.change {
        case let .createCategory(row):
            var body: [String: Any] = ["name": row.name, "record_type": row.kind.rawValue]
            if let parent = row.parentID { body["parent_id"] = try serverCategory(parent) }
            return BudgetWireMutation(method: "POST", path: "/categories", body: try encoded(body), key: key, result: .category)
        case let .renameCategory(row):
            return BudgetWireMutation(method: "PATCH", path: "/categories/\(try serverCategory(row.id))",
                                      body: try encoded(["name": row.name]), key: key, etag: try required(tag), result: .category)
        case let .moveCategory(row):
            return try categoryMove(row, placement: .end, pending: pending)
        case let .placeCategory(row, placement):
            return try categoryMove(row, placement: placement, pending: pending)
        case let .deleteCategory(row, branch, records):
            let categories = try branch.map(serverCategory).sorted()
            let removed = try records.map(serverRecord).sorted()
            let digest = categories.map { "category:\($0)\n" }.joined() + removed.map { "record:\($0)\n" }.joined()
            return BudgetWireMutation(method: "DELETE", path: "/categories/\(try serverCategory(row.id))",
                                      query: ["expected_category_count": String(categories.count),
                                              "expected_record_count": String(removed.count), "expected_snapshot": sha256(digest)],
                                      key: key, etag: try required(tag))
        case let .writeRecord(row, previous, target):
            let id = try previous.map { _ in try serverRecord(row.id) }
            let body = try recordBody(row, previous: previous, target: target)
            return BudgetWireMutation(method: id == nil ? "POST" : "PATCH", path: id.map { "/records/\($0)" } ?? "/records",
                                      body: try encoded(body), key: key, etag: id == nil ? nil : try required(tag), result: .record)
        case let .moveRecord(row, placement):
            var fields: [String: Any] = ["occurred_on": row.date, "order_revision": try required(pending.orderRevision)]
            try addPlacement(placement, resolve: serverRecord, to: &fields)
            return BudgetWireMutation(method: "POST", path: "/records/\(try serverRecord(row.id))/move",
                                      body: try encoded(fields), key: key, etag: try required(tag), result: .recordMove)
        case let .deleteRecord(row):
            return BudgetWireMutation(method: "DELETE", path: "/records/\(try serverRecord(row.id))", key: key,
                                      etag: try required(tag))
        case let .preferences(from, to):
            var fields: [String: String] = [:]
            if from.theme != to.theme { fields["theme"] = to.theme }
            if from.language != to.language { fields["language"] = to.language }
            if from.dateFormat != to.dateFormat { fields["date_format"] = to.dateFormat }
            if from.recordSort != to.recordSort { fields["record_sort"] = (to.recordSort ?? .date).rawValue }
            if from.recordAscending != to.recordAscending { fields["record_sort_direction"] = to.recordAscending == true ? "asc" : "desc" }
            if from.categorySort != to.categorySort { fields["category_sort"] = (to.categorySort ?? .manual).rawValue }
            if from.categoryAscending != to.categoryAscending { fields["category_sort_direction"] = to.categoryAscending == false ? "desc" : "asc" }
            return BudgetWireMutation(method: "PATCH", path: "/account", body: try encoded(["preferences": fields]),
                                      key: key, etag: try required(tag), result: .account)
        case let .currency(from, to, rows):
            var reviewed: [(Int64, String)] = []
            var rates: [[String: Any]] = []
            for row in rows {
                let id = try serverRecord(row.id)
                reviewed.append((id, try required(row.etag)))
                guard let rate = row.rate, rate.source != rate.target else { continue }
                let fields: [String: Any]
                if row.manual {
                    fields = ["id": id, "manual_rate": rate.rate]
                } else {
                    fields = ["id": id, "deferred_conversion": ["rate": rate.rate, "effective_date": rate.date]]
                }
                rates.append(fields)
            }
            let digest = sha256(reviewed.sorted { $0.0 < $1.0 }.map { "\($0.0):\($0.1)\n" }.joined())
            let body = ["source_currency": from, "target_currency": to, "record_revision": digest, "rates": rates] as [String: Any]
            return BudgetWireMutation(method: "POST", path: "/sync/main-currency", body: try encoded(body), key: key)
        }
    }

    private func categoryMove(_ row: BudgetCategory, placement: BudgetPlacement,
                              pending: BudgetPendingEdit) throws -> BudgetWireMutation {
        let parent: Any = try row.parentID.map { try serverCategory($0) as Any } ?? NSNull()
        var fields = ["parent_id": parent, "order_revision": try required(pending.orderRevision)]
        try addPlacement(placement, resolve: serverCategory, to: &fields)
        return BudgetWireMutation(method: "POST", path: "/categories/\(try serverCategory(row.id))/move",
                                  body: try encoded(fields), key: pending.id, etag: try required(pending.etag), result: .categoryMove)
    }

    private func addPlacement(_ placement: BudgetPlacement, resolve: (UUID) throws -> Int64,
                              to fields: inout [String: Any]) throws {
        switch placement {
        case let .before(id): fields["before_id"] = try resolve(id)
        case let .after(id): fields["after_id"] = try resolve(id)
        case .end: break
        }
    }

    private func recordBody(_ row: BudgetTransaction, previous: BudgetTransaction?, target: String) throws -> [String: Any] {
        var body: [String: Any] = [:]
        if previous?.categoryID != row.categoryID { body["category_id"] = try serverCategory(row.categoryID) }
        if previous?.date != row.date { body["occurred_on"] = row.date }
        if previous?.amount != row.amount { body["amount"] = row.amount }
        if previous?.currency != row.currency {
            body["currency"] = row.currency
            if previous != nil { body["currency_change_confirmed"] = true }
        }
        if previous?.note != row.note { body["description"] = row.note.isEmpty ? NSNull() as Any : row.note }
        if let rate = row.savedRate(to: target), row.isManualRate(to: target),
           previous?.savedRate(to: target) != rate || previous?.isManualRate(to: target) != true {
            body["manual_rate"] = rate.rate
        } else if row.currency != target, previous == nil || previous?.currency != row.currency {
            let rate = row.savedRate(to: target)
            body["deferred_conversion"] = rate.map { ["rate": $0.rate, "effective_date": $0.date] } ?? [:]
        }
        if body.isEmpty { body["amount"] = row.amount }
        return body
    }
}

extension BudgetServer.Snapshot {
    func replacing(account: BudgetServer.Account? = nil, records: [Int64: BudgetServer.Record]? = nil) -> Self {
        Self(origin: origin, account: account ?? self.account, categories: categories, records: records ?? self.records,
             cursor: cursor, recordOrderRevision: recordOrderRevision, categoryOrderRevision: categoryOrderRevision)
    }
}

private func required(_ value: String?) throws -> String {
    guard let value, !value.isEmpty else { throw BudgetWorkspaceFailure.missingDependency }
    return value
}

private func encoded(_ fields: [String: Any]) throws -> Data {
    try JSONSerialization.data(withJSONObject: fields, options: [.sortedKeys])
}

private func sha256(_ value: String) -> String {
    SHA256.hash(data: Data(value.utf8)).map { String(format: "%02x", $0) }.joined()
}
