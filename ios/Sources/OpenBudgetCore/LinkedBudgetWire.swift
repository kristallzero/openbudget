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
            let id = try serverCategory(row.id)
            let parent = try row.parentID.map(serverCategory)
            let parentValue: Any = parent.map { $0 as Any } ?? NSNull()
            return BudgetWireMutation(method: "POST", path: "/categories/\(id)/move",
                                      body: try encoded(["parent_id": parentValue, "order_revision": try required(pending.orderRevision)]),
                                      key: key, etag: try required(tag), result: .categoryMove)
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
        case let .deleteRecord(row):
            return BudgetWireMutation(method: "DELETE", path: "/records/\(try serverRecord(row.id))", key: key,
                                      etag: try required(tag))
        case let .preferences(from, to):
            var fields: [String: String] = [:]
            if from.theme != to.theme { fields["theme"] = to.theme }
            if from.language != to.language { fields["language"] = to.language }
            if from.dateFormat != to.dateFormat { fields["date_format"] = to.dateFormat }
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
        } else if row.currency != target, previous == nil || previous?.currency != row.currency || previous?.date != row.date {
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
