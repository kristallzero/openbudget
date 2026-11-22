import Foundation
import OpenBudgetCore
import SwiftUI

struct BudgetCopy {
    let language: String

    var locale: Locale { Locale(identifier: language == "ru" ? "ru_RU" : "en_US") }

    func callAsFunction(_ english: String, _ russian: String) -> String {
        language == "ru" ? russian : english
    }

    func kind(_ kind: TransactionKind, plural: Bool = false) -> String {
        switch kind {
        case .expense: return plural ? self("Expenses", "Расходы") : self("Expense", "Расход")
        case .income: return plural ? self("Income", "Доходы") : self("Income", "Доход")
        }
    }

    func money(_ value: Decimal, _ currency: String) -> String {
        let formatter = NumberFormatter()
        formatter.locale = locale
        formatter.numberStyle = .currency
        formatter.currencyCode = currency
        if let digits = BudgetLedger.currencyPrecision(currency) {
            formatter.minimumFractionDigits = digits
            formatter.maximumFractionDigits = digits
        }
        return formatter.string(from: NSDecimalNumber(decimal: value)) ?? "\(value) \(currency)"
    }

    func day(_ iso: String, format: String) -> String {
        guard let date = ISODate.day(iso) else { return iso }
        let formatter = DateFormatter()
        formatter.locale = locale
        formatter.dateFormat = format.replacingOccurrences(of: "YYYY", with: "yyyy")
            .replacingOccurrences(of: "DD", with: "dd")
        return formatter.string(from: date)
    }

    func validation(_ error: Error) -> String {
        guard let invalid = error as? BudgetLedgerError else {
            return self("The local budget could not be saved.", "Не удалось сохранить локальный бюджет.")
        }
        let translated: String
        switch invalid {
        case .categoryName: translated = "Введите название категории до 128 символов."
        case .duplicateCategory: translated = "Категория с таким названием уже существует у этого типа операций."
        case .categoryTree: translated = "Выберите категорию вне этой ветви. В дереве может быть до пяти уровней."
        case .categoryKind: translated = "Тип категории должен совпадать с типом операции."
        case .missingCategory: translated = "Выберите существующую категорию."
        case .transactionNote: translated = "Введите описание до 128 символов."
        case .amount: translated = "Введите положительную сумму с допустимой для валюты точностью."
        case .currency: translated = "Выберите поддерживаемую валюту."
        case .date: translated = "Укажите допустимую дату."
        case .rate: translated = "Введите положительный курс с точностью до 18 знаков после запятой."
        case .conversion: translated = "Результат пересчёта выходит за пределы допустимой точности."
        case .preferences: translated = "Выберите поддерживаемые язык, тему и формат даты."
        case .placement: translated = "Выбранная позиция больше недоступна."
        case .staleReview: translated = "Бюджет изменился. Проверьте пересчёт ещё раз."
        case .currencyReview: translated = "Проверьте каждый ручной курс и подтвердите отсутствующие курсы."
        }
        return self(invalid.localizedDescription, translated)
    }

    func sort(_ key: BudgetSort) -> String {
        switch key {
        case .date: self("Transaction date and manual order", "Дата операции и ручной порядок")
        case .created: self("Created date", "Дата создания")
        case .modified: self("Modified date", "Дата изменения")
        case .name: self("Name", "Название")
        case .manual: self("Manual order", "Ручной порядок")
        }
    }
}

enum ISODate {
    static func formatter(timezone: String? = nil) -> DateFormatter {
        let formatter = DateFormatter()
        formatter.calendar = Calendar(identifier: .gregorian)
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.timeZone = timezone.flatMap(TimeZone.init(identifier:)) ?? .current
        formatter.dateFormat = "yyyy-MM-dd"
        return formatter
    }

    static func day(_ iso: String) -> Date? { formatter().date(from: iso) }
    static func string(_ date: Date) -> String { formatter().string(from: date) }
}

struct BudgetPalette {
    let dark: Bool

    var surface: Color { hex(dark ? 0x0B1120 : 0xF4F7FC) }
    var card: Color { hex(dark ? 0x111C2E : 0xFFFFFF) }
    var ink: Color { hex(dark ? 0xE7EDF7 : 0x152238) }
    var muted: Color { hex(dark ? 0xAEBED1 : 0x526279) }
    var outline: Color { hex(dark ? 0x465970 : 0x8796AA) }
    var primary: Color { hex(dark ? 0x9BD3FF : 0x12648F) }
    var onPrimary: Color { hex(dark ? 0x00344F : 0xFFFFFF) }
    var selection: Color { hex(dark ? 0x224F73 : 0xCEE8FF) }
    var onSelection: Color { hex(dark ? 0xD0E9FF : 0x0A3455) }
    var income: Color { hex(dark ? 0x83DDB7 : 0x066844) }
    var expense: Color { hex(dark ? 0xFFABA9 : 0xAE252D) }
    var netCard: Color { hex(dark ? 0x83DDB7 : 0xC9F2DD) }
    var onNetCard: Color { hex(0x0B1120) }

    private func hex(_ rgb: UInt32) -> Color {
        Color(
            red: Double((rgb >> 16) & 255) / 255,
            green: Double((rgb >> 8) & 255) / 255,
            blue: Double(rgb & 255) / 255
        )
    }
}

struct BudgetPanel<Content: View>: View {
    @Environment(\.colorScheme) private var scheme
    var fill: Color?
    @ViewBuilder let content: () -> Content

    var body: some View {
        VStack(alignment: .leading, spacing: 14, content: content)
            .padding(24)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(fill ?? BudgetPalette(dark: scheme == .dark).card, in: RoundedRectangle(cornerRadius: 28))
    }
}

struct BudgetOutlinedField<Content: View>: View {
    @Environment(\.colorScheme) private var scheme
    let title: String
    let surface: Color?
    @ViewBuilder let content: () -> Content

    init(_ title: String, surface: Color? = nil, @ViewBuilder content: @escaping () -> Content) {
        self.title = title
        self.surface = surface
        self.content = content
    }

    var body: some View {
        let palette = BudgetPalette(dark: scheme == .dark)
        content()
            .textFieldStyle(.plain)
            .padding(.horizontal, 15)
            .padding(.vertical, 10)
            .frame(maxWidth: .infinity, minHeight: 56, alignment: .leading)
            .overlay(RoundedRectangle(cornerRadius: 4).strokeBorder(palette.outline))
            .overlay(alignment: .topLeading) {
                Text(title)
                    .font(.caption).foregroundStyle(palette.muted)
                    .padding(.horizontal, 4).background(surface ?? palette.card)
                    .offset(x: 11, y: -8)
                    .accessibilityHidden(true)
                    .allowsHitTesting(false)
            }
            .padding(.top, 6)
    }
}

struct BudgetButtonStyle: ButtonStyle {
    @Environment(\.colorScheme) private var scheme
    @Environment(\.isEnabled) private var enabled
    var fullWidth = false

    func makeBody(configuration: Configuration) -> some View {
        let palette = BudgetPalette(dark: scheme == .dark)
        configuration.label
            .font(.subheadline.weight(.medium))
            .foregroundStyle(enabled ? palette.onPrimary : palette.muted)
            .padding(.horizontal, 16)
            .frame(maxWidth: fullWidth ? .infinity : nil, minHeight: 44)
            .background(enabled ? palette.primary : palette.selection, in: Capsule())
            .opacity(configuration.isPressed ? 0.8 : 1)
    }
}

struct BudgetChipStyle: ButtonStyle {
    @Environment(\.colorScheme) private var scheme
    var selected = false

    func makeBody(configuration: Configuration) -> some View {
        let palette = BudgetPalette(dark: scheme == .dark)
        configuration.label
            .font(.subheadline)
            .padding(.horizontal, 12)
            .padding(.vertical, 8)
            .foregroundStyle(selected ? palette.onSelection : palette.muted)
            .background(selected ? palette.selection : Color.clear, in: RoundedRectangle(cornerRadius: 8))
            .overlay(RoundedRectangle(cornerRadius: 8).strokeBorder(selected ? Color.clear : palette.outline))
            .frame(minHeight: 44)
            .contentShape(Rectangle())
            .opacity(configuration.isPressed ? 0.8 : 1)
            .accessibilityAddTraits(selected ? .isSelected : [])
    }
}

enum BudgetIcon: String {
    case overview = "DashboardRounded"
    case journal = "ReceiptLongRounded"
    case settings = "SettingsRounded"
    case category = "FolderRounded"
    case expense = "JournalReceipt"
    case income = "JournalIncome"
    case checked = "SelectedCheck"

    var image: Image {
        #if os(iOS)
        return Image(rawValue).renderingMode(.template)
        #else
        let symbol: String
        switch self {
        case .overview: symbol = "square.grid.2x2"
        case .journal, .expense: symbol = "receipt"
        case .settings: symbol = "gearshape"
        case .category: symbol = "folder"
        case .income: symbol = "arrow.down"
        case .checked: symbol = "checkmark"
        }
        return Image(systemName: symbol)
        #endif
    }
}

extension View {
    @ViewBuilder func budgetInlineTitle() -> some View {
        #if os(iOS)
        navigationBarTitleDisplayMode(.inline)
        #else
        self
        #endif
    }

    @ViewBuilder func decimalKeyboard() -> some View {
        #if os(iOS)
        keyboardType(.decimalPad)
        #else
        self
        #endif
    }
}
