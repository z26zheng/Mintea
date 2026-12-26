from datetime import date
from pathlib import Path
import runpy
import unittest


script = runpy.run_path(str(Path(__file__).resolve().parents[1] / "scripts" / "import_ecb_reference_rates.py"))
parse_publications = script["parse_publications"]
currencies = sorted(script["CURRENCIES"])


def day(published_on, usd="1.23000", omit=None, extra=""):
    quotes = "".join(
        f'<Cube currency="{currency}" rate="{usd if currency == "USD" else "1"}"/>'
        for currency in currencies if currency != omit
    )
    return f'<Cube time="{published_on}">{quotes}{extra}</Cube>'


def feed(*days):
    return (
        '<gesmes:Envelope xmlns:gesmes="http://www.gesmes.org/xml/2002-08-01"'
        ' xmlns="http://www.ecb.int/vocabulary/2002-08-01/eurofxref">'
        '<gesmes:Sender><gesmes:name>European Central Bank</gesmes:name></gesmes:Sender>'
        f'<Cube>{"".join(days)}</Cube></gesmes:Envelope>'
    ).encode()


class TestEcbReferenceRates(unittest.TestCase):
    today = date(2026, 1, 14)

    def test_daily_retains_the_actual_earlier_date_and_decimal_zeros(self):
        [publication] = parse_publications(feed(day("2026-01-09")), self.today)
        self.assertEqual(publication["published_on"], "2026-01-09")
        self.assertEqual(publication["rates"]["USD"], "1.23000")
        self.assertNotIn("EUR", publication["rates"])

    def test_backfill_orders_publications_without_filling_gaps(self):
        payload = feed(day("2026-01-13"), day("2026-01-09"))
        publications = parse_publications(payload, self.today, backfill=True)
        self.assertEqual([value["published_on"] for value in publications], ["2026-01-09", "2026-01-13"])
        with self.assertRaises(ValueError):
            parse_publications(payload, self.today)

    def test_rejects_incomplete_duplicate_or_extra_currency(self):
        for bad_day in [
            day("2026-01-09", omit="GBP"),
            day("2026-01-09", extra='<Cube currency="USD" rate="1.23000"/>'),
            day("2026-01-09", extra='<Cube currency="EUR" rate="1"/>'),
        ]:
            with self.subTest(bad_day=bad_day), self.assertRaises(ValueError):
                parse_publications(feed(bad_day), self.today)

    def test_rejects_invalid_rates_dates_and_source(self):
        for invalid in ["0", "0.00", "1e-3", "-1.2", " 1", "NaN", "1,25"]:
            with self.subTest(rate=invalid), self.assertRaises(ValueError):
                parse_publications(feed(day("2026-01-09", usd=invalid)), self.today)
        for invalid in ["2026-01-15", "2026-01-10", "2026-01-00", "20260109"]:
            with self.subTest(date=invalid), self.assertRaises(ValueError):
                parse_publications(feed(day(invalid)), self.today)
        good = day("2026-01-09")
        for payload in [feed(), feed(good, good), b'<!DOCTYPE foo>' + feed(good),
                        feed(good).replace(b"European Central Bank", b"Another Bank")]:
            with self.subTest(payload=payload), self.assertRaises(ValueError):
                parse_publications(payload, self.today, backfill=True)
