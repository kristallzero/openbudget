import Foundation
import OpenBudgetCore
import SwiftUI

private var defaultBudgetOrigin: String {
    #if DEBUG
    return "http://127.0.0.1:8088"
    #else
    return "https://localhost:8088"
    #endif
}

private var allowLocalBudgetOrigin: Bool {
    #if DEBUG
    return true
    #else
    return false
    #endif
}

struct BudgetSignIn: View {
    let workspace: BudgetWorkspace
    let copy: BudgetCopy
    let didLink: () -> Void
    @Environment(\.dismiss) private var dismiss
    @Environment(\.colorScheme) private var scheme
    @State private var origin: String
    @State private var email: String
    @State private var password = ""
    @State private var registering = false
    @State private var submitting = false
    @State private var failure: String?

    init(workspace: BudgetWorkspace, copy: BudgetCopy, didLink: @escaping () -> Void) {
        self.workspace = workspace
        self.copy = copy
        self.didLink = didLink
        _origin = State(initialValue: workspace.origin?.absoluteString ?? defaultBudgetOrigin)
        _email = State(initialValue: workspace.account?.email ?? "")
    }

    private var palette: BudgetPalette { BudgetPalette(dark: scheme == .dark) }
    private var title: String { registering ? copy("Create account", "Создать аккаунт") : copy("Sign in", "Войти") }

    var body: some View {
        ScrollView {
            BudgetPanel {
                Text(registering ? copy("Create your OpenBudget account", "Создайте аккаунт OpenBudget")
                     : copy("Sign in to OpenBudget", "Войдите в OpenBudget"))
                    .font(.title3.weight(.semibold)).accessibilityAddTraits(.isHeader)
                Text(workspace.status == .needsSignIn
                     ? copy("Sign in again to continue syncing.", "Войдите снова, чтобы продолжить синхронизацию.")
                     : copy("Your budget on your server", "Ваш бюджет на вашем сервере"))
                    .foregroundStyle(palette.muted)
                BudgetOutlinedField(copy("Email", "Электронная почта")) {
                    emailField
                }
                BudgetOutlinedField(copy("Password", "Пароль")) {
                    SecureField(copy("Password", "Пароль"), text: $password, prompt: Text(""))
                        .textContentType(registering ? .newPassword : .password)
                        .accessibilityIdentifier("account-password")
                }
                if origin != defaultBudgetOrigin || workspace.account != nil {
                    Text(origin).font(.footnote).foregroundStyle(palette.muted)
                        .textSelection(.enabled)
                }
                if workspace.account == nil {
                    NavigationLink {
                        BudgetServerAddress(origin: $origin, copy: copy)
                    } label: {
                        Text(copy("Custom server", "Другой сервер"))
                            .font(.subheadline).foregroundStyle(palette.primary)
                            .padding(.horizontal, 16)
                            .frame(minHeight: 44, alignment: .leading)
                    }
                    .accessibilityIdentifier("account-custom-server")
                }
                if let failure {
                    Label(failure, systemImage: "exclamationmark.circle")
                        .foregroundStyle(palette.expense)
                        .accessibilityIdentifier("account-error")
                }
                Button {
                    submit()
                } label: {
                    if submitting { ProgressView().tint(palette.onPrimary) }
                    else { Text(title) }
                }
                .buttonStyle(BudgetButtonStyle(fullWidth: true))
                .disabled(submitting || email.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || password.isEmpty)
                .accessibilityIdentifier("account-submit")
                if workspace.account == nil {
                    Button(registering ? copy("Use an existing account", "Использовать существующий аккаунт")
                           : copy("Create account", "Создать аккаунт")) {
                        registering.toggle()
                        password = ""
                        failure = nil
                    }
                    .font(.subheadline).foregroundStyle(palette.primary)
                    .padding(.horizontal, 16)
                    .frame(minHeight: 44, alignment: .leading)
                }
            }
            .padding(.horizontal, 20)
            .padding(.vertical, 12)
            .frame(maxWidth: 520)
            .frame(maxWidth: .infinity)
        }
        .background(palette.surface)
        .foregroundStyle(palette.ink)
        .navigationTitle(title)
        .budgetInlineTitle()
        .toolbar {
            ToolbarItem(placement: .cancellationAction) {
                Button(copy("Cancel", "Отмена")) { dismiss() }.disabled(submitting)
            }
        }
        .interactiveDismissDisabled(submitting)
    }

    @ViewBuilder private var emailField: some View {
        let field = TextField(copy("Email", "Электронная почта"), text: $email, prompt: Text(""))
            .accessibilityIdentifier("account-email")
            .textContentType(.username)
        #if os(iOS)
        field.keyboardType(.emailAddress).textInputAutocapitalization(.never).autocorrectionDisabled()
        #else
        field
        #endif
    }

    private func submit() {
        guard !submitting else { return }
        submitting = true
        failure = nil
        Task { @MainActor in
            defer { submitting = false }
            do {
                try await workspace.signIn(origin: origin, email: email.trimmingCharacters(in: .whitespacesAndNewlines),
                                           password: password, register: registering, allowLoopbackHTTP: allowLocalBudgetOrigin)
                password = ""
                didLink()
            } catch {
                failure = copy.accountError(error)
            }
        }
    }
}

private struct BudgetServerAddress: View {
    @Binding var origin: String
    let copy: BudgetCopy
    @Environment(\.dismiss) private var dismiss
    @Environment(\.colorScheme) private var scheme
    @State private var draft = ""
    @State private var failure: String?

    var body: some View {
        let palette = BudgetPalette(dark: scheme == .dark)
        ScrollView {
            BudgetPanel {
                Text(copy("Connect to your server", "Подключитесь к своему серверу"))
                    .font(.title3.weight(.semibold)).accessibilityAddTraits(.isHeader)
                Text(copy("Enter the address of your OpenBudget server.", "Введите адрес вашего сервера OpenBudget."))
                    .foregroundStyle(palette.muted)
                BudgetOutlinedField(copy("Server address", "Адрес сервера")) {
                    serverField
                }
                Text(copy("Use a full address, including https://.", "Укажите полный адрес, включая https://."))
                    .font(.footnote).foregroundStyle(palette.muted)
                if let failure { Text(failure).foregroundStyle(palette.expense) }
                Button(copy("Use this server", "Использовать этот сервер")) {
                    do {
                        let server = try BudgetServer(origin: draft, allowLoopbackHTTP: allowLocalBudgetOrigin)
                        origin = server.origin.absoluteString
                        dismiss()
                    } catch { failure = copy.accountError(error) }
                }
                .buttonStyle(BudgetButtonStyle(fullWidth: true))
                .accessibilityIdentifier("account-apply-server")
                Button(copy("Use default server", "Использовать сервер по умолчанию")) {
                    origin = defaultBudgetOrigin
                    dismiss()
                }
                .font(.subheadline).foregroundStyle(palette.primary)
                .padding(.horizontal, 16)
                .frame(minHeight: 44)
                Button(copy("Cancel", "Отмена"), role: .cancel) { dismiss() }
                    .font(.subheadline).foregroundStyle(palette.primary)
                    .padding(.horizontal, 16)
                    .frame(minHeight: 44)
            }
            .padding(.horizontal, 20)
            .padding(.vertical, 12)
            .frame(maxWidth: 520)
            .frame(maxWidth: .infinity)
        }
        .onAppear { draft = origin }
        .background(palette.surface)
        .foregroundStyle(palette.ink)
        .navigationTitle(copy("Custom server", "Другой сервер"))
        .budgetInlineTitle()
    }

    @ViewBuilder private var serverField: some View {
        let field = TextField("https://budget.example", text: $draft).accessibilityIdentifier("account-server-url")
        #if os(iOS)
        field.keyboardType(.URL).textInputAutocapitalization(.never).autocorrectionDisabled()
        #else
        field
        #endif
    }
}

struct BudgetSyncSheet: View {
    let workspace: BudgetWorkspace
    let copy: BudgetCopy
    let reauthenticate: () -> Void
    let reviewGuest: () -> Void
    let didSignOut: () -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var confirmSignOut = false
    @State private var selection: ConflictChoice?
    @State private var failure: String?

    var body: some View {
        Form {
            Section {
                LabeledContent(copy("Status", "Статус"), value: copy.syncStatus(workspace.status))
                    .accessibilityIdentifier("sync-current-status")
                LabeledContent(copy("Pending changes", "Изменения в очереди"), value: String(workspace.pendingCount))
                    .accessibilityIdentifier("sync-pending-count")
                if let lastSync = workspace.lastSync {
                    LabeledContent(copy("Last sync", "Последняя синхронизация"),
                                   value: lastSync.formatted(.dateTime.month().day().hour().minute().locale(copy.locale)))
                }
                if let email = workspace.account?.email { Text(email) }
                if let origin = workspace.origin { Text(origin.absoluteString).font(.footnote) }
                Button(copy("Sync now", "Синхронизировать")) {
                    Task { await workspace.sync() }
                }
                .disabled(workspace.status == .syncing || workspace.status == .needsSignIn)
                .accessibilityIdentifier("sync-now")
                if workspace.status == .needsSignIn {
                    Button(copy("Sign in again", "Войти снова"), action: reauthenticate)
                        .accessibilityIdentifier("sync-sign-in-again")
                }
                if workspace.mergePreview != nil {
                    Button(copy("Review local budget", "Проверить локальный бюджет"), action: reviewGuest)
                }
            }
            if !workspace.conflicts.isEmpty {
                Section(copy("Conflicts", "Конфликты")) {
                    ForEach(workspace.conflicts) { conflict in
                        VStack(alignment: .leading, spacing: 8) {
                            Text(conflict.description).font(.headline)
                            Text(conflict.message).font(.subheadline).foregroundStyle(.secondary)
                            LabeledContent(copy("Local version", "Локальная версия"), value: conflict.localSummary)
                            LabeledContent(copy("Server version", "Версия сервера"), value: conflict.serverSummary
                                           ?? copy("No current item", "Запись отсутствует"))
                            Button(copy("Keep server version", "Оставить версию сервера")) {
                                selection = .init(id: conflict.id, useServer: true)
                            }
                            .buttonStyle(.borderless)
                            .accessibilityIdentifier("sync-keep-server")
                            if conflict.canUseLocal {
                                Button(copy("Use local changes", "Применить свои изменения")) {
                                    selection = .init(id: conflict.id, useServer: false)
                                }
                                .buttonStyle(.borderless)
                                .accessibilityIdentifier("sync-keep-local")
                            }
                        }
                    }
                }
            }
            Section {
                Button(copy("Sign out", "Выйти"), role: .destructive) { confirmSignOut = true }
                    .accessibilityIdentifier("sync-sign-out")
            }
            if let failure { Text(failure).foregroundStyle(.red) }
        }
        .navigationTitle(copy("Synchronization", "Синхронизация"))
        .budgetInlineTitle()
        .toolbar {
            ToolbarItem(placement: .cancellationAction) {
                Button(copy("Close", "Закрыть")) { dismiss() }.accessibilityIdentifier("sync-close")
            }
        }
        .confirmationDialog(copy("Sign out?", "Выйти из аккаунта?"), isPresented: $confirmSignOut, titleVisibility: .visible) {
            Button(copy("Sign out", "Выйти"), role: .destructive) {
                Task { @MainActor in
                    do {
                        try await workspace.signOut()
                        didSignOut()
                    } catch { failure = copy.accountError(error) }
                }
            }
            Button(copy("Cancel", "Отмена"), role: .cancel) {}
        } message: {
            Text(copy("Your guest budget will open. Edits for this account stay on this device.",
                      "Откроется гостевой бюджет. Правки этого аккаунта останутся на устройстве."))
        }
        .confirmationDialog(copy("Resolve this conflict?", "Разрешить конфликт?"), isPresented: Binding(get: { selection != nil }, set: {
            if !$0 { selection = nil }
        }), titleVisibility: .visible, presenting: selection) { choice in
            Button(copy("Confirm", "Подтвердить"), role: choice.useServer ? .destructive : nil) {
                do {
                    try workspace.resolveConflict(choice.id, useServer: choice.useServer)
                    Task { await workspace.sync() }
                } catch { failure = copy.accountError(error) }
            }
            Button(copy("Cancel", "Отмена"), role: .cancel) {}
        } message: { choice in
            Text(choice.useServer
                 ? copy("The conflicting local edit and dependent edits will leave the queue.",
                        "Конфликтующая локальная правка и зависящие от неё изменения будут удалены из очереди.")
                 : copy("The local edit will be submitted against the reviewed server version.",
                        "Локальная правка будет отправлена для проверенной версии на сервере."))
        }
    }

    private struct ConflictChoice {
        let id: UUID
        let useServer: Bool
    }
}

struct BudgetGuestMerge: View {
    let preview: BudgetMergePreview
    let workspace: BudgetWorkspace
    let copy: BudgetCopy
    let finish: () -> Void
    @State private var skipping = Set<UUID>()
    @State private var failure: String?

    var body: some View {
        Form {
            Section {
                LabeledContent(copy("Local categories", "Локальные категории"), value: String(preview.guestCategoryCount))
                LabeledContent(copy("Local transactions", "Локальные операции"), value: String(preview.guestTransactionCount))
                if !preview.duplicates.isEmpty {
                    Text(copy("Possible duplicates. Both transactions are kept by default.",
                              "Возможные дубли. По умолчанию сохраняются обе операции."))
                        .foregroundStyle(.secondary)
                }
            }
            ForEach(preview.duplicates) { entry in
                Section {
                    LabeledContent(copy("On this device", "На устройстве"), value: summary(entry.guest))
                    ForEach(entry.matches) { record in
                        LabeledContent(copy("On the server", "На сервере"), value: summary(record))
                    }
                    Toggle(copy("Treat as one transaction", "Считать одной операцией"), isOn: Binding(
                        get: { skipping.contains(entry.id) },
                        set: { if $0 { skipping.insert(entry.id) } else { skipping.remove(entry.id) } }
                    ))
                    .accessibilityIdentifier("merge-duplicate")
                }
            }
            Section {
                Button(copy("Merge budgets", "Объединить бюджеты")) { apply(merge: true) }
                    .buttonStyle(BudgetButtonStyle(fullWidth: true))
                    .accessibilityIdentifier("merge-apply")
                Button(copy("Keep separate", "Оставить отдельно")) { apply(merge: false) }
                    .accessibilityIdentifier("merge-keep-separate")
            }
            if let failure { Text(failure).foregroundStyle(.red) }
        }
        .navigationTitle(copy("Review local budget", "Проверить локальный бюджет"))
        .budgetInlineTitle()
        .interactiveDismissDisabled()
    }

    private func summary(_ transaction: BudgetTransaction) -> String {
        let date = copy.day(transaction.date, format: workspace.ledger?.preferences.dateFormat ?? "DD.MM.YYYY")
        return [transaction.note, transaction.amount + " " + transaction.currency, date]
            .filter { !$0.isEmpty }.joined(separator: " · ")
    }

    private func apply(merge: Bool) {
        do {
            if merge { try workspace.mergeGuest(skipping: skipping) }
            else { try workspace.dismissMerge() }
            finish()
            Task { await workspace.sync() }
        } catch { failure = copy.accountError(error) }
    }
}

extension BudgetCopy {
    func syncStatus(_ status: BudgetSyncStatus) -> String {
        switch status {
        case .guest: self("Local budget", "Локальный бюджет")
        case .offline: self("Offline", "Офлайн")
        case .syncing: self("Syncing…", "Синхронизация…")
        case .synced: self("Synced", "Синхронизировано")
        case .needsSignIn: self("Sign in again", "Войти снова")
        case .conflict: self("Review changes", "Проверить изменения")
        }
    }

    func accountError(_ error: Error) -> String {
        if let failure = error as? BudgetServer.Failure {
            switch failure {
            case .invalidOrigin: return self("Enter a valid HTTPS server address.", "Введите допустимый HTTPS-адрес сервера.")
            case .wrongAccount: return self("Sign in with the account that owns this budget.", "Войдите в аккаунт, которому принадлежит этот бюджет.")
            case .http(401, _, _): return self("Check your email and password, then try again.", "Проверьте почту и пароль и повторите попытку.")
            case .snapshotChanged: return self("The budget changed while downloading. Try again.", "Бюджет изменился при загрузке. Повторите попытку.")
            default: break
            }
        }
        if error is URLError {
            return self("Could not reach the OpenBudget server. Check the address and connection.",
                        "Сервер OpenBudget недоступен. Проверьте адрес и подключение.")
        }
        return error.localizedDescription
    }
}

struct BudgetAccountSettings: View {
    let account: BudgetServer.Account
    let workspace: BudgetWorkspace
    let copy: BudgetCopy
    let signInAgain: () -> Void
    @Environment(\.colorScheme) private var scheme
    @State private var email: String
    @State private var currentPassword = ""
    @State private var newPassword = ""
    @State private var isSaving = false
    @State private var failure: String?

    init(account: BudgetServer.Account, workspace: BudgetWorkspace, copy: BudgetCopy, signInAgain: @escaping () -> Void) {
        self.account = account
        self.workspace = workspace
        self.copy = copy
        self.signInAgain = signInAgain
        _email = State(initialValue: account.email)
    }

    private var normalizedEmail: String { email.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() }
    private var emailChanged: Bool { normalizedEmail != account.email.lowercased() }

    var body: some View {
        let palette = BudgetPalette(dark: scheme == .dark)
        VStack(alignment: .leading, spacing: 14) {
            BudgetOutlinedField(copy("Email", "Электронная почта")) {
                emailInput
            }
            BudgetOutlinedField(copy("Current password", "Текущий пароль")) {
                SecureField(copy("Current password", "Текущий пароль"), text: $currentPassword)
                    .textContentType(.password)
            }
            Text(copy("Required to change your email or password.", "Требуется для смены почты или пароля."))
                .font(.caption).foregroundStyle(palette.muted)
            BudgetOutlinedField(copy("New password", "Новый пароль")) {
                SecureField(copy("New password", "Новый пароль"), text: $newPassword)
                    .textContentType(.newPassword)
            }
            Text(copy("8–128 characters, letters and digits", "8–128 символов, буквы и цифры"))
                .font(.caption).foregroundStyle(palette.muted)
            if let failure { Text(failure).font(.footnote).foregroundStyle(palette.expense) }
            Button(copy("Save changes", "Сохранить изменения"), action: save)
                .buttonStyle(BudgetButtonStyle())
                .disabled(isSaving || normalizedEmail.isEmpty || (!emailChanged && newPassword.isEmpty)
                          || currentPassword.isEmpty
                          || workspace.status == .needsSignIn || workspace.status == .offline)
                .accessibilityIdentifier("account-save-credentials")
        }
        .padding(.vertical, 10)
        .onChange(of: account.email) { oldEmail, newEmail in
            if email == oldEmail { email = newEmail }
        }
    }

    @ViewBuilder private var emailInput: some View {
        let field = TextField(copy("Email", "Электронная почта"), text: $email)
            .textContentType(.emailAddress)
        #if os(iOS)
        field.keyboardType(.emailAddress).textInputAutocapitalization(.never).autocorrectionDisabled()
        #else
        field
        #endif
    }

    private func save() {
        isSaving = true
        failure = nil
        Task { @MainActor in
            defer { isSaving = false }
            do {
                try await workspace.updateCredentials(
                    email: emailChanged ? normalizedEmail : nil,
                    currentPassword: currentPassword,
                    newPassword: newPassword.isEmpty ? nil : newPassword
                )
                email = workspace.account?.email ?? email
                currentPassword = ""
                newPassword = ""
                if workspace.status == .needsSignIn { signInAgain() }
            } catch { failure = copy.accountError(error) }
        }
    }
}
