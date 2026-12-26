# MX Integration institution coverage check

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
- `accountTypeCoverage: "not_reported"` applies to every result. The institution schema defines products and operational metadata. MX documents account types on account objects associated with a user or member. Confirming institution-specific checking, savings, card, or other type coverage requires MX to provide an approved institution-to-account-type mapping or an authorized fictional test fixture with representative accounts.

If MX returns HTTP 404, verify the Integration credentials and the project’s catalog access. MX can return 404 for authentication failures as well as missing resources. [Authentication and IP allowlisting](https://docs.mx.com/api-reference/platform-api/v20260929/overview/authentication-and-security)

## MX references

- [Platform API environments](https://docs.mx.com/api-reference/platform-api/v20260929/overview/introduction)
- [Authentication and IP allowlisting](https://docs.mx.com/api-reference/platform-api/v20260929/overview/authentication-and-security)
- [List institutions](https://docs.mx.com/api-reference/platform-api/v20260929/reference/institutions/list-institutions)
- [Read institution](https://docs.mx.com/api-reference/platform-api/v20260929/reference/institutions/read-institution)
- [Accounts overview and account types](https://docs.mx.com/api-reference/platform-api/v20260929/reference/accounts)
