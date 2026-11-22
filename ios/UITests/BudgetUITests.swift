import XCTest

final class BudgetUITests: XCTestCase {
    @MainActor
    func testGuestBudgetAndFileScreens() throws {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launch()
        guard app.buttons["guest-sign-in"].waitForExistence(timeout: 10) else {
            throw XCTSkip("Use an isolated simulator with a guest OpenBudget workspace.")
        }
        let suffix = String(UUID().uuidString.prefix(6))
        let note = "Guest offline " + suffix
        let category = "Guest QA " + suffix
        tap(app.buttons["add-transaction"])
        enter(app.textFields["transaction-amount"], "12.34")
        tap(app.buttons["transaction-new-category"])
        enter(app.textFields["category-name"], category)
        tap(app.buttons["save-category"])
        enter(app.textViews["transaction-note"].exists ? app.textViews["transaction-note"] : app.textFields["transaction-note"], note)
        tap(app.buttons["transaction-toolbar-save"])

        app.terminate()
        app.launch()
        XCTAssertTrue(app.buttons["guest-sign-in"].waitForExistence(timeout: 10))
        tap(app.tabBars.buttons["Transactions"])
        XCTAssertTrue(record(note, in: app).waitForExistence(timeout: 10))
        capture(app, "iOS-guest-journal")
        tap(app.buttons["journal-import"])
        XCTAssertTrue(app.buttons["files-choose"].waitForExistence(timeout: 6))
        capture(app, "iOS-import-choose")
        tap(app.buttons["Cancel"].firstMatch)
        tap(app.buttons["journal-export"])
        XCTAssertTrue(app.buttons["files-export"].waitForExistence(timeout: 6))
        capture(app, "iOS-export-options")
    }

    @MainActor
    func testExpandedReportsRetainPeriodAndOpenMatchingJournal() {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launch()
        XCTAssertTrue(app.buttons["guest-sign-in"].waitForExistence(timeout: 10))

        let suffix = String(UUID().uuidString.prefix(6))
        let note = "Report transaction " + suffix
        tap(app.buttons["add-transaction"])
        enter(app.textFields["transaction-amount"], "8.25")
        tap(app.buttons["transaction-new-category"])
        enter(app.textFields["category-name"], "Report QA " + suffix)
        tap(app.buttons["save-category"])
        enter(app.textViews["transaction-note"].exists ? app.textViews["transaction-note"] : app.textFields["transaction-note"], note)
        tap(app.buttons["transaction-toolbar-save"])

        tap(app.buttons["overview-period"])
        tap(app.buttons["All time"].firstMatch)
        tap(app.buttons["report-period-apply"])
        reveal(app.buttons["overview-category-details"], in: app)
        tap(app.buttons["overview-category-details"])
        XCTAssertTrue(app.navigationBars["Category report"].waitForExistence(timeout: 5))
        XCTAssertEqual(app.staticTexts["report-date-range"].label, "All time")
        tap(app.buttons["report-category-level"])
        tap(app.buttons["Level 3"].firstMatch)
        XCTAssertTrue(app.buttons["report-category-level"].label.contains("Level 3"))
        tap(app.buttons["Income"].firstMatch)
        XCTAssertTrue(app.staticTexts["No converted transactions in these categories."].waitForExistence(timeout: 5))

        tap(app.navigationBars["Category report"].buttons["Overview"])
        reveal(app.buttons["overview-activity-details"], in: app)
        tap(app.buttons["overview-activity-details"])
        XCTAssertTrue(app.navigationBars["Activity report"].waitForExistence(timeout: 5))
        XCTAssertEqual(app.staticTexts["report-date-range"].label, "All time")
        tap(app.buttons["report-activity-interval"])
        tap(app.buttons["Quarter"].firstMatch)
        XCTAssertTrue(app.buttons["report-activity-interval"].label.contains("Quarter"))
        let period = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH %@", "report-period-")).firstMatch
        reveal(period, in: app)
        tap(period)
        XCTAssertTrue(app.buttons["journal-report-dates"].waitForExistence(timeout: 5))
        XCTAssertTrue(record(note, in: app).waitForExistence(timeout: 5))
    }

    @MainActor
    func testGuestImportsAndExportsLocalFile() throws {
        guard ProcessInfo.processInfo.environment["OPENBUDGET_TEST_LOCAL_FILES"] == "1" else {
            throw XCTSkip("Enable the local Files round trip on an isolated simulator.")
        }
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launch()
        XCTAssertTrue(app.buttons["guest-sign-in"].waitForExistence(timeout: 10))
        tap(app.tabBars.buttons["Transactions"])
        let suffix = String(UUID().uuidString.prefix(6))
        let note = "Portable offline " + suffix
        tap(app.buttons["journal-add-transaction"])
        enter(app.textFields["transaction-amount"], "8.25")
        tap(app.buttons["transaction-new-category"])
        enter(app.textFields["category-name"], "Files QA " + suffix)
        tap(app.buttons["save-category"])
        enter(app.textViews["transaction-note"].exists ? app.textViews["transaction-note"] : app.textFields["transaction-note"], note)
        tap(app.buttons["transaction-toolbar-save"])

        tap(app.buttons["journal-export"])
        tap(app.buttons["files-format-xlsx"])
        capture(app, "iOS-export-options-verified")
        tap(app.buttons["files-export"])
        let save = app.buttons["Save"].firstMatch
        XCTAssertTrue(save.waitForExistence(timeout: 15))
        capture(app, "iOS-export-picker")
        save.tap()
        let replace = app.alerts.buttons["Replace"].firstMatch
        if replace.waitForExistence(timeout: 3) { replace.tap() }
        XCTAssertTrue(app.buttons["journal-export"].waitForExistence(timeout: 10))

        let original = record(note, in: app)
        XCTAssertTrue(original.waitForExistence(timeout: 8))
        original.press(forDuration: 1)
        tap(app.buttons["Delete"].firstMatch)
        tap(app.alerts.buttons["Delete"])
        XCTAssertTrue(original.waitForNonExistence(timeout: 8))

        tap(app.buttons["journal-import"])
        tap(app.buttons["files-choose"])
        let fixtureLabel = NSPredicate(format: "label CONTAINS[c] %@ OR identifier CONTAINS[c] %@",
                                       "OpenBudget-", "OpenBudget-")
        let fixture = app.cells.matching(fixtureLabel).firstMatch
        waitForFilePicker(app)
        if !fixture.waitForExistence(timeout: 3) {
            let search = app.navigationBars["FullDocumentManagerViewControllerNavigationBar"].searchFields.firstMatch
            tap(search)
            search.typeText("OpenBudget-")
        }
        tapFileIcon(fixture, in: app)
        tap(app.buttons["files-validate"])
        XCTAssertTrue(app.staticTexts["Ready to import: 1"].waitForExistence(timeout: 8))
        capture(app, "iOS-import-review")
        tap(app.buttons["files-commit"])
        XCTAssertTrue(app.staticTexts["files-import-result"].waitForExistence(timeout: 8))
        let done = app.buttons["Done"].firstMatch
        if done.exists { done.tap() } else { tap(app.buttons["Close"].firstMatch) }
        XCTAssertTrue(original.waitForExistence(timeout: 8))
    }

    @MainActor
    func testLinkedBudgetReceivesWebEditsAndReplaysOfflineWrites() async throws {
        let values = ProcessInfo.processInfo.environment
        guard let control = values["OPENBUDGET_TEST_CONTROL"].flatMap(URL.init(string:)) else {
            throw XCTSkip("Set OPENBUDGET_TEST_CONTROL for the isolated integration fixture.")
        }
        continueAfterFailure = false
        let fixture: Fixture = try await request(control.appendingPathComponent("fixture"))
        let app = XCUIApplication()
        app.launch()
        try await signal("online", at: control)
        tap(app.buttons["guest-sign-in"])
        capture(app, "iOS-sign-in")
        tap(app.buttons["account-custom-server"])
        replace(app.textFields["account-server-url"], with: fixture.origin)
        capture(app, "iOS-custom-server")
        tap(app.buttons["account-apply-server"])
        enter(app.textFields["account-email"], fixture.email)
        enter(app.secureTextFields["account-password"], fixture.password)
        tap(app.buttons["account-submit"])
        if app.buttons["merge-keep-separate"].waitForExistence(timeout: 5) {
            tap(app.buttons["merge-keep-separate"])
        }
        XCTAssertTrue(app.buttons["sync-status"].waitForExistence(timeout: 15))
        tap(app.tabBars.buttons["Transactions"])
        XCTAssertTrue(record(fixture.initialNote, in: app).waitForExistence(timeout: 10))
        tap(app.tabBars.buttons["Overview"])
        XCTAssertTrue(app.staticTexts["budget-net"].label.contains("7.00"))
        capture(app, "iOS-linked-overview")
        tap(app.tabBars.buttons["Settings"])
        capture(app, "iOS-linked-settings")

        try await signal("offline", at: control)
        app.terminate()
        app.launch()
        let status = app.buttons["sync-status"]
        let offline = XCTNSPredicateExpectation(predicate: NSPredicate(format: "label == %@", "Offline"), object: status)
        await fulfillment(of: [offline], timeout: 20)
        XCTAssertTrue(app.staticTexts["budget-net"].label.contains("7.00"))
        tap(app.tabBars.buttons["Transactions"])
        XCTAssertTrue(record(fixture.initialNote, in: app).waitForExistence(timeout: 8))

        let localNote = "iOS queued offline"
        tap(app.buttons["journal-add-transaction"])
        enter(app.textFields["transaction-amount"], "5.50")
        tap(app.buttons["transaction-category"])
        tap(app.buttons[fixture.category].firstMatch)
        enter(app.textViews["transaction-note"].exists ? app.textViews["transaction-note"] : app.textFields["transaction-note"], localNote)
        tap(app.buttons["transaction-toolbar-save"])
        XCTAssertTrue(record(localNote, in: app).waitForExistence(timeout: 8))
        tap(app.tabBars.buttons["Overview"])
        XCTAssertTrue(app.staticTexts["budget-net"].label.contains("12.50"))
        app.terminate()
        app.launch()
        tap(app.tabBars.buttons["Transactions"])
        XCTAssertTrue(record(localNote, in: app).waitForExistence(timeout: 8))
        capture(app, "iOS-linked-offline")
        try await signal("web-edit-ready", at: control)

        var edited = false
        for _ in 0..<120 {
            let ready: Ready = try await request(control.appendingPathComponent("web-edited"))
            if ready.ready { edited = true; break }
            try await Task.sleep(for: .seconds(2))
        }
        XCTAssertTrue(edited, "The isolated web edit must be saved while iOS is offline.")
        try await signal("online", at: control)
        tap(app.buttons["sync-status"])
        let syncNow = app.buttons["sync-now"]
        if syncNow.waitForExistence(timeout: 6), syncNow.isEnabled { syncNow.tap() }
        tap(app.buttons["sync-close"])
        XCTAssertTrue(record(fixture.editedNote, in: app).waitForExistence(timeout: 35))
        XCTAssertTrue(record(localNote, in: app).exists)
        capture(app, "iOS-web-edit-synced")
        tap(app.tabBars.buttons["Overview"])
        XCTAssertTrue(app.staticTexts["budget-net"].label.contains("16.75"))
        tap(app.buttons["sync-status"])
        tap(app.buttons["sync-sign-out"])
        tap(app.buttons.matching(NSPredicate(format: "label == %@ AND identifier != %@", "Sign out", "sync-sign-out")).firstMatch)
        XCTAssertTrue(app.buttons["guest-sign-in"].waitForExistence(timeout: 10))
    }

    @MainActor private func tap(_ element: XCUIElement, file: StaticString = #filePath, line: UInt = #line) {
        XCTAssertTrue(element.waitForExistence(timeout: 10), element.debugDescription, file: file, line: line)
        element.tap()
    }

    @MainActor private func reveal(_ element: XCUIElement, in app: XCUIApplication) {
        for _ in 0..<8 where !element.isHittable {
            app.swipeUp()
        }
    }

    @MainActor private func tapFileIcon(_ cell: XCUIElement, in app: XCUIApplication,
                                        file: StaticString = #filePath, line: UInt = #line) {
        XCTAssertTrue(cell.waitForExistence(timeout: 10), cell.debugDescription, file: file, line: line)
        let fileView = app.collectionViews["File View"].firstMatch
        // In icon mode the cell extends below the file image and its tappable label.
        let verticalOffset = fileView.value as? String == "Icon Mode" ? 0.25 : 0.5
        cell.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: verticalOffset)).tap()
    }

    @MainActor private func waitForFilePicker(_ app: XCUIApplication,
                                              file: StaticString = #filePath, line: UInt = #line) {
        let picker = app.navigationBars["FullDocumentManagerViewControllerNavigationBar"].firstMatch
        XCTAssertTrue(picker.waitForExistence(timeout: 15), file: file, line: line)
    }

    @MainActor private func enter(_ element: XCUIElement, _ value: String) {
        tap(element)
        element.typeText(value)
    }

    @MainActor private func replace(_ element: XCUIElement, with value: String) {
        tap(element)
        let old = element.value as? String ?? ""
        element.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: old.count) + value)
    }

    @MainActor private func record(_ note: String, in app: XCUIApplication) -> XCUIElement {
        let label = NSPredicate(format: "label CONTAINS[c] %@", note)
        return app.buttons.matching(label).firstMatch
    }

    @MainActor private func capture(_ app: XCUIApplication, _ name: String) {
        let attachment = XCTAttachment(screenshot: app.screenshot())
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }

    private func request<Response: Decodable>(_ url: URL, method: String = "GET") async throws -> Response {
        var request = URLRequest(url: url, timeoutInterval: 5)
        request.httpMethod = method
        let (data, response) = try await URLSession.shared.data(for: request)
        let status = try XCTUnwrap((response as? HTTPURLResponse)?.statusCode)
        XCTAssertEqual(status, 200)
        return try JSONDecoder().decode(Response.self, from: data)
    }

    private func signal(_ action: String, at origin: URL) async throws {
        let ready: Ready = try await request(origin.appendingPathComponent(action), method: "POST")
        XCTAssertTrue(ready.ready)
    }

    private struct Fixture: Decodable {
        let origin: String
        let email: String
        let password: String
        let category: String
        let initialNote: String
        let editedNote: String
    }

    private struct Ready: Decodable { let ready: Bool }
}
