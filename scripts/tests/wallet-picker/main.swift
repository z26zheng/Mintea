import Foundation

let dates = ISO8601DateFormatter()
let posted = dates.date(from: "2026-03-09T00:30:00Z")!
let occurred = dates.date(from: "2026-03-08T02:30:00Z")!
let now = dates.date(from: "2026-03-10T12:00:00Z")!
let zone = TimeZone(identifier: "America/Los_Angeles")!
let account = UUID()

func fixture(
  id: UUID = UUID(), accountID: UUID = account, status: WalletPickerTransaction.Status = .booked,
  amount: Decimal = Decimal(string: "42.00")!, currency: String = "USD",
  direction: WalletPickerTransaction.Direction? = .debit, postedDate: Date? = posted,
  transactionDate: Date = occurred, merchant: String? = nil, description: String = "Fictional merchant"
) -> WalletPickerTransaction {
  WalletPickerTransaction(id: id, accountID: accountID, status: status, amount: amount, currency: currency,
                          direction: direction, postedDate: postedDate, transactionDate: transactionDate,
                          merchantName: merchant, description: description)
}

func evaluate(_ transactions: [WalletPickerTransaction]) -> [String: Any] {
  WalletPickerSelection.payload(for: transactions, timeZone: zone, now: now)
}

let result = evaluate([
  fixture(merchant: " Store\u{0009}Name\u{202E}\u{2028} "),
  fixture(amount: Decimal(string: "90071992547409.91")!, direction: .credit),
  fixture(merchant: String(repeating: "x", count: 79) + "e\u{0301}"),
  fixture(merchant: "\u{202E}", description: "\u{2029}"),
  fixture(status: .pending),
  fixture(amount: Decimal(string: "90071992547409.92")!),
  fixture(amount: Decimal(string: "1.001")!),
  fixture(amount: -1),
  fixture(amount: 0),
  fixture(amount: .nan),
  fixture(currency: "GBP"),
  fixture(direction: nil),
  fixture(postedDate: nil),
  fixture(postedDate: now.addingTimeInterval(1)),
  fixture(transactionDate: now.addingTimeInterval(1)),
  fixture(status: .unsupported),
])

let rows = result["rows"] as? [[String: Any]] ?? []
precondition(result["status"] as? String == "selected" && result["pending"] as? Int == 1)
precondition(result["unsupported"] as? Int == 11 && rows.count == 4)
precondition(Set(rows[0].keys) == ["label", "cents", "direction", "postingDay", "transactionDay"])
precondition(rows[0]["label"] as? String == "Store Name" && rows[0]["cents"] as? Int64 == 4_200)
precondition(rows[0]["postingDay"] as? String == "2026-03-08" && rows[0]["transactionDay"] as? String == "2026-03-07")
precondition(rows[1]["direction"] as? String == "credit" && rows[1]["cents"] as? Int64 == 9_007_199_254_740_991)
precondition(rows[2]["label"] as? String == String(repeating: "x", count: 79))
precondition(rows[3]["label"] as? String == "Wallet transaction")

let duplicate = fixture()
precondition(evaluate([])["status"] as? String == "cancelled")
precondition(evaluate([duplicate, duplicate])["status"] as? String == "failed")
precondition(evaluate([fixture(), fixture(accountID: UUID(), status: .pending)])["status"] as? String == "mixed_accounts")
precondition(evaluate((0..<101).map { _ in fixture() })["status"] as? String == "too_many")
precondition(evaluate((0..<100).map { _ in fixture() })["status"] as? String == "selected")
let pendingOnly = evaluate([fixture(status: .pending)])
precondition(pendingOnly["status"] as? String == "selected" && pendingOnly["pending"] as? Int == 1)
precondition((pendingOnly["rows"] as? [[String: Any]])?.isEmpty == true)
print("Wallet Picker synthetic selection checks passed.")
