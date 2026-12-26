# MX Integration catalog and fixture checks

Use the operator check to see which products MX Integration reports for a named US financial institution. It reads the institution catalog and then verifies the selected institution by GUID. Output contains match counts, operational and client status, OAuth availability, and documented product names.

## Run the check

Use an existing, authorized MX Integration project and an IP on its MX allowlist. Set the following environment variables in the private operator environment before running the check.

| Variable | Value |
| --- | --- |
| `MINTEA_MX_INTEGRATION_CHECK` | `1` to opt in |
| `MINTEA_MX_INTEGRATION_CLIENT_ID` | Existing Integration client ID |
| `MINTEA_MX_INTEGRATION_API_KEY` | Existing Integration API key |
| `MINTEA_MX_INSTITUTION_NAME` | Public institution name as it appears in the MX catalog |
| `MINTEA_MX_INSTITUTION_GUID` | Optional independently reviewed MX institution GUID for an ambiguous exact name |

```sh
node --experimental-strip-types scripts/check-mx-integration.mjs
```

The catalog check uses HTTPS on `int-api.mx.com` with `Accept-Version: v20260929`. It reads the institution list and a single matched institution. It checks at most four pages of 25 rows and one detail response within 10 seconds and a shared 1 MiB response limit. It uses the name search and country filter, includes blocked institutions, and requires an exact name plus the reviewed GUID when one is supplied. The script reports ambiguity if several institution records have the same exact name and no GUID was supplied.

## Interpret the result

- `observed` means the detail response matched the selected Integration catalog record. Its `products` describe features such as transaction aggregation, transaction history, statements, verification, and investments.
- `ambiguous` means several MX records share the exact name. Compare their GUIDs in an approved institution catalog before selecting one.
- `no_verified_match` means the check found no exact match for the supplied name and optional GUID in the Integration results. MX Integration has a narrower catalog than Production, and MX excludes unregistered OAuth institutions from institution responses. Treat an absent entry as missing evidence for production coverage.
- `unnamedEntries` counts results that MX returned with a null name. They count toward catalog pagination, while `matchedEntries` counts rows whose names match the search. Confirming a match requires the exact name in both the list and detail responses.
- `accountTypeCoverage: "not_reported"` applies to every catalog result. The institution schema defines products and operational metadata. To observe account types linked to a fictional test member, use the fixture check below.

If MX returns HTTP 404, verify the Integration credentials and the project’s catalog access. MX can return 404 for authentication failures as well as missing resources. [Authentication and IP allowlisting](https://docs.mx.com/api-reference/platform-api/v20260929/overview/authentication-and-security)

## Check an authorized fictional member

Use an existing fictional user and a member already authorized through an MX test institution in Integration. The member must be connected and have finished aggregating. Use the same credential settings and command as the catalog check, and add these variables in the private operator environment. [MX test institutions](https://docs.mx.com/resources/test-platform) · [Member connection statuses](https://docs.mx.com/api-reference/platform-api/v20260929/reference/members#member-connection-statuses)

| Variable | Value |
| --- | --- |
| `MINTEA_MX_INTEGRATION_FIXTURE_CHECK` | `1` in addition to `MINTEA_MX_INTEGRATION_CHECK=1` |
| `MINTEA_MX_FIXTURE_USER_GUID` | MX-generated `USR-` GUID for the approved fictional user |
| `MINTEA_MX_FIXTURE_MEMBER_GUID` | MX-generated `MBR-` GUID for that user’s approved fictional member |
| `MINTEA_MX_FIXTURE_INSTITUTION_CODE` | `mxbank`, `mx_bank_oauth`, `mxcu_credential`, or `mxcu_oauth`, as appropriate for that fixture |
| `MINTEA_MX_INSTITUTION_GUID` | Optional independently verified institution GUID for the fixture |

The fixture check reads the specified member on `int-api.mx.com` and verifies its user, test institution, and connection before listing accounts for that member. The account reads share the same 10-second and 1 MiB limit as the member lookup and use at most four pages of 25 accounts. The check validates page counts, account identity, and any returned member, user, or institution references. It uses the member-scoped listing and account `self` path when the optional account companions are absent. [Read member](https://docs.mx.com/api-reference/platform-api/v20260929/reference/members/read-member) · [List member accounts](https://docs.mx.com/api-reference/platform-api/v20260929/reference/accounts/list-member-accounts)

The result contains the number of accounts observed and counts by documented account type. MX uses `ANY` or a null type for unclassified accounts. The tool counts unfamiliar types without printing their values. MX’s account response includes masked numbers and balances, which the tool discards along with names, identifiers, and other unused fields. It uses the read-only member and account endpoints for the existing fixture. [Accounts overview and account types](https://docs.mx.com/api-reference/platform-api/v20260929/reference/accounts)

These counts describe the accounts MX returned for this fictional member. An empty list or a missing type leaves that coverage unverified. The catalog check still runs on its own when fixture mode is unset. An MX Integration fixture cannot establish production institution availability or coverage. [Platform API environments](https://docs.mx.com/api-reference/platform-api/v20260929/overview/introduction)

## Check transactions on one approved fictional checking account

Use the same command and Integration credentials. Set `MINTEA_MX_INTEGRATION_CHECK=1` and the fictional user, member, and institution variables listed above. Leave `MINTEA_MX_INTEGRATION_FIXTURE_CHECK` unset and add the following settings in the private operator environment.

| Variable | Value |
| --- | --- |
| `MINTEA_MX_INTEGRATION_TRANSACTIONS_CHECK` | `1` to opt into the transaction check |
| `MINTEA_MX_FIXTURE_ACCOUNT_GUID` | MX-generated `ACT-` GUID for the approved fictional checking account |
| `MINTEA_MX_TRANSACTIONS_FIRST_DATE` | First transaction date to include, in `YYYY-MM-DD` format |
| `MINTEA_MX_TRANSACTIONS_THROUGH_DATE` | Last transaction date to include, in `YYYY-MM-DD` format |

The check verifies the existing connected test member and reads the single account under that member. It requires a nonmanual `CHECKING` account and `USD` in `feed.currency_code` before requesting transactions. MX removed currency from the base account in v20260929. The account lookup requests the documented `feed` companion and stops when that companion cannot verify USD. The check reads up to four member-scoped transaction pages of 25 and rechecks the member and account before reporting. Every response shares the 10-second and 1 MiB limit. [Read member account](https://docs.mx.com/api-reference/platform-api/v20260929/reference/accounts/read-member-account) · [v20260929 upgrade guide](https://docs.mx.com/api-reference/platform-api/v20260929/overview/upgrade-guide) · [List transactions by account per member](https://docs.mx.com/api-reference/platform-api/v20260929/reference/transactions/list-transactions-by-account-per-member)

Choose up to 31 calendar dates through the current UTC day. MX filters its date query on `transaction.date` and applies `to_date` at midnight, so the check sends the following day as the upper bound. `endBoundaryRows` counts any entries on that following date, which the check excludes from classification. The `posted` count covers eligible posted rows in the selected transaction-date window. `postedOutsideWindow` counts the subset whose `posted_at` falls outside the corresponding UTC interval. This observes a transaction-date cohort. It cannot establish a complete posting-date history. [List transactions by account per member](https://docs.mx.com/api-reference/platform-api/v20260929/reference/transactions/list-transactions-by-account-per-member)

The output contains counts only. `pending` is separate from posted activity. MX’s `CREDIT` and `DEBIT` values determine direction, and `zeroAmounts` counts exact posted zeroes separately. The check uses the original JSON numeric token to distinguish exact cents and zero without rounding or summing amounts. Unsupported rows include non-USD currency, uncertain status, manual or split records, unverified dates, missing or unusable descriptions on nonzero postings, and amounts outside the supported exact-cent range. Scientific notation and fractional cents are unsupported. [List transactions by account per member](https://docs.mx.com/api-reference/platform-api/v20260929/reference/transactions/list-transactions-by-account-per-member)

A repeated transaction GUID, incomplete or inconsistent page, out-of-range transaction date, or changed account import time stops the check before it emits counts. MX can replace a pending transaction with a posted transaction under a new GUID. The check counts each eligible posted row as observed and does not infer links between GUIDs or reconcile corrections. Offset pagination cannot prove an atomic snapshot. Actual Integration coverage for a fixture remains unknown until an authorized operator runs the check. [List transactions by account per member](https://docs.mx.com/api-reference/platform-api/v20260929/reference/transactions/list-transactions-by-account-per-member)

The internal observation keeps both dates, signed cents, and masked descriptions in memory. The command still prints counts only. The [fictional replay test](../tests/observedBankFeedReplay.test.mjs) supplies an independently known posting window and expected rows before it exercises a private preview in a disposable database. An observed transaction window, even when every page agrees, supplies neither a posting checkpoint nor evidence for deleting an entry.

## MX references

- [Platform API environments](https://docs.mx.com/api-reference/platform-api/v20260929/overview/introduction)
- [Authentication and IP allowlisting](https://docs.mx.com/api-reference/platform-api/v20260929/overview/authentication-and-security)
- [List institutions](https://docs.mx.com/api-reference/platform-api/v20260929/reference/institutions/list-institutions)
- [Read institution](https://docs.mx.com/api-reference/platform-api/v20260929/reference/institutions/read-institution)
- [Testing with MX Bank](https://docs.mx.com/resources/test-platform/mxbank)
- [Testing with MXCU](https://docs.mx.com/resources/test-platform/mxcu/)
- [Accounts overview and account types](https://docs.mx.com/api-reference/platform-api/v20260929/reference/accounts)
