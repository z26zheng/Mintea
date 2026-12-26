import Foundation

enum WalletPickerStatus: String {
  case cancelled, unavailable, tooMany = "too_many", mixedAccounts = "mixed_accounts", failed

  var payload: [String: Any] { ["status": rawValue] }
}

struct WalletPickerTransaction {
  enum Status { case booked, pending, unsupported }
  enum Direction: String { case debit, credit }

  let id: UUID
  let accountID: UUID
  let status: Status
  let amount: Decimal
  let currency: String
  let direction: Direction?
  let postedDate: Date?
  let transactionDate: Date
  let merchantName: String?
  let description: String
}

enum WalletPickerSelection {
  static let maximum = 100
  private static let maximumCents = Decimal(9_007_199_254_740_991 as Int64)

  static func payload(for transactions: [WalletPickerTransaction], timeZone: TimeZone, now: Date) -> [String: Any] {
    guard let first = transactions.first else { return WalletPickerStatus.cancelled.payload }
    guard transactions.count <= maximum else { return WalletPickerStatus.tooMany.payload }
    guard transactions.allSatisfy({ $0.accountID == first.accountID }) else {
      return WalletPickerStatus.mixedAccounts.payload
    }
    guard Set(transactions.map(\.id)).count == transactions.count else { return WalletPickerStatus.failed.payload }

    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = timeZone
    var rows = [[String: Any]]()
    var pending = 0
    var unsupported = 0
    for transaction in transactions {
      if transaction.status == .pending {
        pending += 1
        continue
      }
      guard transaction.status == .booked, transaction.currency == "USD", let direction = transaction.direction,
        let cents = exactCents(transaction.amount),
        let postingDay = day(transaction.postedDate, calendar: calendar, now: now),
        let transactionDay = day(transaction.transactionDate, calendar: calendar, now: now)
      else {
        unsupported += 1
        continue
      }
      rows.append([
        "label": cleanLabel(transaction.merchantName) ?? cleanLabel(transaction.description) ?? "Wallet transaction",
        "cents": cents,
        "direction": direction.rawValue,
        "postingDay": postingDay,
        "transactionDay": transactionDay,
      ])
    }
    return ["status": "selected", "rows": rows, "pending": pending, "unsupported": unsupported]
  }

  private static func exactCents(_ amount: Decimal) -> Int64? {
    guard !amount.isNaN, amount > 0 else { return nil }
    var source = amount
    var scaled = Decimal()
    guard NSDecimalMultiplyByPowerOf10(&scaled, &source, 2, .plain) == .noError,
      scaled <= maximumCents else { return nil }
    var integral = Decimal()
    NSDecimalRound(&integral, &scaled, 0, .plain)
    guard scaled == integral else { return nil }
    return NSDecimalNumber(decimal: integral).int64Value
  }

  private static func day(_ date: Date?, calendar: Calendar, now: Date) -> String? {
    guard let date, date.timeIntervalSinceReferenceDate.isFinite, date <= now else { return nil }
    let components = calendar.dateComponents([.era, .year, .month, .day], from: date)
    guard components.era == 1, let year = components.year, (1...9_999).contains(year),
      let month = components.month, let day = components.day else { return nil }
    return String(format: "%04d-%02d-%02d", year, month, day)
  }

  private static func cleanLabel(_ value: String?) -> String? {
    guard let value else { return nil }
    var scalars = String.UnicodeScalarView()
    for scalar in value.unicodeScalars {
      switch scalar.properties.generalCategory {
      case .control, .format, .lineSeparator, .paragraphSeparator:
        scalars.append(" ")
      default:
        scalars.append(scalar)
      }
    }
    let cleaned = String(scalars).trimmingCharacters(in: .whitespacesAndNewlines)
    var end = cleaned.startIndex
    var remaining = 80
    while end < cleaned.endIndex {
      let next = cleaned.index(after: end)
      let width = cleaned[end..<next].unicodeScalars.count
      guard width <= remaining else { break }
      remaining -= width
      end = next
    }
    let label = cleaned[..<end].trimmingCharacters(in: .whitespacesAndNewlines)
    return label.isEmpty ? nil : label
  }
}
