import Foundation
import OpenBudgetCore
import SwiftUI

@main
struct OpenBudgetApp: App {
    @State private var budget = BudgetModel()

    var body: some Scene {
        WindowGroup {
            BudgetHome(budget: budget)
        }
    }
}

@Observable
@MainActor
final class BudgetModel {
    let workspace = BudgetWorkspace()
    var ledger: BudgetLedger? { workspace.ledger }
    var loadFailed = false

    func open() {
        guard ledger == nil else { return }
        do {
            try workspace.open()
            loadFailed = false
        } catch {
            loadFailed = true
        }
    }

    func apply(_ edit: (inout BudgetLedger) throws -> Void) throws {
        try workspace.apply(edit)
        if workspace.account != nil { Task { await workspace.sync() } }
    }
}

private enum BudgetTab: Hashable {
    case overview, transactions, settings
}

private enum BudgetAccountPage: String, Identifiable {
    case signIn, status, merge
    var id: String { rawValue }
}

private struct BudgetHome: View {
    let budget: BudgetModel
    @Environment(\.colorScheme) private var scheme
    @Environment(\.scenePhase) private var scenePhase
    @State private var tab: BudgetTab = .overview
    @State private var editor: TransactionSelection?
    @State private var journalKind: TransactionKind?
    @State private var journalCategory: UUID?
    @State private var journalDates: ClosedRange<String>?
    @State private var accountPage: BudgetAccountPage?
    @State private var reviewAfterSignIn = false

    var body: some View {
        let copy = BudgetCopy(language: budget.ledger?.preferences.language ?? "en")
        Group {
            if let ledger = budget.ledger {
                TabView(selection: $tab) {
                    NavigationStack {
                        BudgetOverview(ledger: ledger, copy: copy, add: { editor = .init(record: nil) }, openJournal: { kind, category, dates in
                            journalKind = kind
                            journalCategory = category
                            journalDates = dates
                            tab = .transactions
                        }, edit: { editor = .init(record: $0) })
                            .navigationTitle(copy("Overview", "Обзор"))
                            .budgetInlineTitle()
                            .toolbar { accountToolbar(copy) }
                    }
                    .tabItem { Label { Text(copy("Overview", "Обзор")) } icon: { BudgetIcon.overview.image } }
                    .tag(BudgetTab.overview)

                    NavigationStack {
                        BudgetJournal(ledger: ledger, copy: copy, add: { editor = .init(record: nil) }, edit: {
                            editor = .init(record: $0)
                        }, budget: budget, kind: $journalKind, categoryID: $journalCategory, dates: $journalDates)
                        .navigationTitle(copy("Transactions", "Операции"))
                        .budgetInlineTitle()
                        .toolbar { accountToolbar(copy) }
                    }
                    .tabItem { Label { Text(copy("Transactions", "Операции")) } icon: { BudgetIcon.journal.image } }
                    .tag(BudgetTab.transactions)

                    NavigationStack {
                        BudgetSettings(budget: budget, ledger: ledger, copy: copy, accountAction: showAccount,
                                       signInAgain: { accountPage = .signIn })
                            .navigationTitle(copy("Settings", "Настройки"))
                            .budgetInlineTitle()
                    }
                    .tabItem { Label { Text(copy("Settings", "Настройки")) } icon: { BudgetIcon.settings.image } }
                    .tag(BudgetTab.settings)
                }
                .sheet(item: $editor) { selection in
                    NavigationStack {
                        TransactionEditor(budget: budget, copy: copy, record: selection.record)
                    }
                }
                .sheet(item: $accountPage, onDismiss: {
                    if reviewAfterSignIn {
                        reviewAfterSignIn = false
                        if budget.workspace.mergePreview != nil { accountPage = .merge }
                    }
                }) { page in
                    NavigationStack {
                        switch page {
                        case .signIn:
                            BudgetSignIn(workspace: budget.workspace, copy: copy) {
                                reviewAfterSignIn = true
                                accountPage = nil
                                tab = .overview
                                Task { await budget.workspace.sync() }
                            }
                        case .status:
                            BudgetSyncSheet(workspace: budget.workspace, copy: copy,
                                            reauthenticate: { accountPage = .signIn }, reviewGuest: { accountPage = .merge },
                                            didSignOut: { accountPage = nil; tab = .overview })
                        case .merge:
                            if let preview = budget.workspace.mergePreview {
                                BudgetGuestMerge(preview: preview, workspace: budget.workspace, copy: copy) { accountPage = nil }
                            }
                        }
                    }
                }
                .preferredColorScheme(colorScheme(ledger.preferences.theme))
            } else if budget.loadFailed {
                ContentUnavailableView {
                    Label(copy("Cannot open the local budget", "Не удалось открыть локальный бюджет"), systemImage: "exclamationmark.triangle")
                } actions: {
                    Button(copy("Try again", "Повторить"), action: budget.open)
                }
            } else {
                ProgressView()
            }
        }
        .environment(\.locale, copy.locale)
        .tint(BudgetPalette(dark: (colorScheme(budget.ledger?.preferences.theme ?? "system") ?? scheme) == .dark).primary)
        .task(id: scenePhase) {
            budget.open()
            guard scenePhase == .active else { return }
            while !Task.isCancelled {
                await budget.workspace.sync()
                do { try await Task.sleep(for: .seconds(15)) }
                catch { return }
            }
        }
    }

    @ToolbarContentBuilder private func accountToolbar(_ copy: BudgetCopy) -> some ToolbarContent {
        if #available(iOS 26.0, macOS 26.0, *) {
            ToolbarItem(placement: .primaryAction) { accountControl(copy) }
                .sharedBackgroundVisibility(.hidden)
        } else {
            ToolbarItem(placement: .primaryAction) { accountControl(copy) }
        }
    }

    @ViewBuilder private func accountControl(_ copy: BudgetCopy) -> some View {
        if budget.workspace.account != nil {
            Button(copy.syncStatus(budget.workspace.status), action: showAccount)
                .font(.subheadline.weight(.medium))
                .accessibilityIdentifier("sync-status")
        } else {
            Button(copy("Sign in", "Войти"), action: showAccount)
                .buttonStyle(BudgetButtonStyle())
                .accessibilityIdentifier("guest-sign-in")
        }
    }

    private func showAccount() {
        accountPage = budget.workspace.account == nil ? .signIn : .status
    }

    private func colorScheme(_ theme: String) -> ColorScheme? {
        switch theme {
        case "light": return .light
        case "dark": return .dark
        default: return nil
        }
    }
}

private struct TransactionSelection: Identifiable {
    let id = UUID()
    let record: BudgetTransaction?
}
