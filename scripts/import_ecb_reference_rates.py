#!/usr/bin/env python3
"""Import official ECB reference rates with a direct, administrator-only database connection."""

import argparse
from datetime import date, datetime
import json
import re
import subprocess
import sys
import urllib.request
import xml.etree.ElementTree as ET
from zoneinfo import ZoneInfo


DAILY_URL = "https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml"
BACKFILL_URL = "https://www.ecb.europa.eu/stats/eurofxref/eurofxref-hist-90d.xml"
GESMES = "{http://www.gesmes.org/xml/2002-08-01}"
CUBE = "{http://www.ecb.int/vocabulary/2002-08-01/eurofxref}Cube"
CURRENCIES = frozenset("""
    AUD BRL CAD CHF CNY CZK DKK GBP HKD HUF IDR ILS INR ISK JPY KRW MXN MYR
    NOK NZD PHP PLN RON SEK SGD THB TRY USD ZAR
""".split())
RATE = re.compile(r"[0-9]{1,12}(\.[0-9]{1,16})?")
MAX_BYTES = 256 * 1024


def parse_publications(payload, today, *, backfill=False):
    if len(payload) > MAX_BYTES:
        raise ValueError("ECB feed exceeds the expected size.")
    xml = payload.decode("utf-8-sig")
    if "<!DOCTYPE" in xml or "<!ENTITY" in xml:
        raise ValueError("Unexpected XML declaration in the ECB feed.")
    root = ET.fromstring(xml)
    cubes = root.findall(CUBE)
    if root.tag != f"{GESMES}Envelope" or len(cubes) != 1 or cubes[0].attrib or root.findtext(
        f"{GESMES}Sender/{GESMES}name"
    ) != "European Central Bank":
        raise ValueError("Unexpected ECB feed structure or publisher.")

    days = list(cubes[0])
    if not 1 <= len(days) <= (90 if backfill else 1):
        raise ValueError("Unexpected number of ECB publications.")
    publications = []
    seen_dates = set()
    for day in days:
        if day.tag != CUBE or day.attrib.keys() != {"time"}:
            raise ValueError("Unexpected ECB publication structure.")
        published_on = day.attrib["time"]
        publication_date = date.fromisoformat(published_on)
        if (publication_date.isoformat() != published_on or publication_date > today
                or publication_date < date(1999, 1, 4) or publication_date.weekday() >= 5
                or published_on in seen_dates):
            raise ValueError("Unexpected or duplicate ECB publication date.")
        seen_dates.add(published_on)

        rates = {}
        for quote in day:
            if quote.tag != CUBE or quote.attrib.keys() != {"currency", "rate"} or len(quote):
                raise ValueError("Unexpected ECB quote structure.")
            currency, rate = quote.attrib["currency"], quote.attrib["rate"]
            if currency not in CURRENCIES or currency in rates:
                raise ValueError(f"Unexpected or duplicate currency on {published_on}.")
            if not RATE.fullmatch(rate) or not re.search(r"[1-9]", rate):
                raise ValueError(f"Invalid ECB rate on {published_on}.")
            rates[currency] = rate
        if rates.keys() != CURRENCIES:
            raise ValueError(f"Incomplete ECB publication on {published_on}.")
        publications.append({"published_on": published_on, "rates": rates})

    return sorted(publications, key=lambda publication: publication["published_on"])


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--backfill", action="store_true", help="Read the ECB's 90-day feed. Default: daily feed.")
    parser.add_argument("--apply", action="store_true", help="Import through the mintea_reference_rates libpq service. Default: validate only.")
    args = parser.parse_args()

    url = BACKFILL_URL if args.backfill else DAILY_URL
    with urllib.request.urlopen(url, timeout=20) as response:
        if response.geturl() != url:
            raise ValueError("The ECB feed URL redirected.")
        payload = response.read(MAX_BYTES + 1)
    today = datetime.now(ZoneInfo("Europe/Berlin")).date()
    publications = parse_publications(payload, today, backfill=args.backfill)
    first, last = publications[0]["published_on"], publications[-1]["published_on"]
    print(f"Validated {len(publications)} ECB publications from {first} to {last}.", flush=True)
    if args.apply:
        # No database credentials belong on the command line. Configure this
        # libpq service and its passfile separately with the migration admin.
        payload_sql = json.dumps(publications).replace("'", "''")
        subprocess.run([
            "psql", "--dbname=service=mintea_reference_rates sslmode=verify-full",
            "--no-psqlrc", "--no-password", "--set=ON_ERROR_STOP=1", "--single-transaction", "--file=-",
        ], input=f"select public.import_ecb_reference_rates('{payload_sql}'::json) as publications_added;\n",
            text=True, check=True, timeout=60)


if __name__ == "__main__":
    try:
        main()
    except (ET.ParseError, OSError, ValueError, subprocess.SubprocessError) as error:
        sys.exit(f"ECB import failed. {error}")
