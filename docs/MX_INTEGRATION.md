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

The script uses HTTPS on `int-api.mx.com` with `Accept-Version: v20260929`. Its only requests are the institution list and a single matched institution read. It checks at most four pages of 25 rows and one detail response within 10 seconds and a shared 1 MiB response limit. It uses the name search and country filter, includes blocked institutions, and requires an exact name plus the reviewed GUID when one is supplied. The script reports ambiguity if several institution records have the same exact name and no GUID was supplied.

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

## MX references

- [Platform API environments](https://docs.mx.com/api-reference/platform-api/v20260929/overview/introduction)
- [Authentication and IP allowlisting](https://docs.mx.com/api-reference/platform-api/v20260929/overview/authentication-and-security)
- [List institutions](https://docs.mx.com/api-reference/platform-api/v20260929/reference/institutions/list-institutions)
- [Read institution](https://docs.mx.com/api-reference/platform-api/v20260929/reference/institutions/read-institution)
- [Testing with MX Bank](https://docs.mx.com/resources/test-platform/mxbank)
- [Testing with MXCU](https://docs.mx.com/resources/test-platform/mxcu/)
- [Accounts overview and account types](https://docs.mx.com/api-reference/platform-api/v20260929/reference/accounts)
