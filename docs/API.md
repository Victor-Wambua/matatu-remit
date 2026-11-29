# API

The routes the page calls with `fetch('/api/...')`. In the demo the Hono app answers them inside the page; a Node or Worker deployment would serve the same routes.
Every example below was produced by running the request against the app (`npm run api-doc`) with the in-process simulator as the gateway and invented data.

**Conventions.** Bodies are JSON objects; unexpected fields are refused. Answers are `{ "data": ... }` or `{ "error": { "code", "message", "field"? } }`.
State-changing requests need the session cookie, the `X-CSRF-Token` returned by sign-in, a same-origin `Origin`, and an `Idempotency-Key` (8 to 128 printable
characters). The same key with the same body returns the first answer; with a different body it is refused with `409 idempotency_conflict`. Amounts are whole
shillings (integers). Dates are Nairobi calendar dates, `YYYY-MM-DD`. Roles are checked on every route; the table is in [THREATS.md](THREATS.md).

## Sign in

### Sign in

`POST /api/auth/login`

Request body:

```json
{
  "username": "wanjala",
  "pin": "246810"
}
```

Response `200`:

```json
{
  "data": {
    "csrf": "DiEvGw34Hzj8Kj5WUPLplMzFqtk72BqP",
    "user": {
      "id": 3,
      "name": "wanjala user",
      "role": "crew",
      "crewId": 1
    }
  }
}
```

### A wrong PIN looks the same as an unknown user

`POST /api/auth/login`

Request body:

```json
{
  "username": "nobody",
  "pin": "000000"
}
```

Response `401`:

```json
{
  "error": {
    "code": "unauthorized",
    "message": "That username and PIN do not match."
  }
}
```

## A crew member pays by prompt

### Start a prompt

`POST /api/pay/requests` with `Idempotency-Key: doc-pay-0000001`

Request body:

```json
{
  "amountKes": 2000,
  "phone": "0712 345 678",
  "provider": "simulator"
}
```

Response `202`:

```json
{
  "data": {
    "id": "MRF4019AE6",
    "provider": "simulator",
    "amountKes": 2000,
    "chargedKes": 2000,
    "status": "pending",
    "phoneMasked": "2547****678",
    "flags": [],
    "message": "Check your phone for the M-Pesa prompt and enter your PIN. After you approve, we confirm it with M-Pesa. That can take up to 30 seconds, and nothing is marked paid until then.",
    "remittanceId": null,
    "receiptNo": null,
    "isTest": false,
    "creditDate": null,
    "afterCloseFor": null,
    "mpesaReceipt": null,
    "expiresAt": 1794808890000,
    "needsPerson": false
  }
}
```

### The same request again returns the same payment

`POST /api/pay/requests` with `Idempotency-Key: doc-pay-0000001`

Request body:

```json
{
  "amountKes": 2000,
  "phone": "0712 345 678",
  "provider": "simulator"
}
```

Response `202`:

```json
{
  "data": {
    "id": "MRF4019AE6",
    "provider": "simulator",
    "amountKes": 2000,
    "chargedKes": 2000,
    "status": "pending",
    "phoneMasked": "2547****678",
    "flags": [],
    "message": "Check your phone for the M-Pesa prompt and enter your PIN. After you approve, we confirm it with M-Pesa. That can take up to 30 seconds, and nothing is marked paid until then.",
    "remittanceId": null,
    "receiptNo": null,
    "isTest": false,
    "creditDate": null,
    "afterCloseFor": null,
    "mpesaReceipt": null,
    "expiresAt": 1794808890000,
    "needsPerson": false
  }
}
```

### Over what is owed

`POST /api/pay/requests` with `Idempotency-Key: doc-pay-0000002`

Request body:

```json
{
  "amountKes": 90000,
  "phone": "0712 345 678",
  "provider": "simulator"
}
```

Response `422`:

```json
{
  "error": {
    "code": "unprocessable",
    "message": "Enter an amount from KES 1 up to KES 3,000, which is what you owe.",
    "field": "amount"
  }
}
```

### Poll until the gateway says succeeded

`GET /api/pay/requests/MRF4019AE6`

Response `200`:

```json
{
  "data": {
    "id": "MRF4019AE6",
    "provider": "simulator",
    "amountKes": 2000,
    "chargedKes": 2000,
    "status": "succeeded",
    "phoneMasked": "2547****678",
    "flags": [],
    "message": "Paid. The money has been recorded against what you owe.",
    "remittanceId": 1,
    "receiptNo": "MR-000001",
    "isTest": false,
    "creditDate": "2026-11-16",
    "afterCloseFor": null,
    "mpesaReceipt": "SIMF7A6448",
    "expiresAt": 1794808890000,
    "needsPerson": false
  }
}
```

### The receipt

`GET /api/receipts/1`

Response `200`:

```json
{
  "data": {
    "receiptNo": "MR-000001",
    "isTest": false,
    "amountKes": 2000,
    "method": "mpesa_prompt",
    "crewId": 1,
    "crewName": "Wanjala",
    "plate": "KZA 101A",
    "mpesaReceipt": "SIMF7A6448",
    "payerMasked": "2547****678",
    "receivedAt": 1794808806000,
    "creditDate": "2026-11-16",
    "afterCloseFor": null,
    "note": "Prompt MRF4019AE6"
  }
}
```

### The crew member’s own home

`GET /api/me/home`

Response `200`:

```json
{
  "data": {
    "crew": {
      "id": 1,
      "name": "Wanjala"
    },
    "vehicle": {
      "id": 1,
      "plate": "KZA 101A",
      "route": "Route A",
      "role": "driver",
      "shareBp": 10000,
      "mates": ["Chebet"]
    },
    "today": "2026-11-16",
    "dayStatus": "working",
    "statusNote": "",
    "cutoffMin": 1200,
    "pastCutoff": false,
    "rule": "A shortfall is carried forward in full.",
    "position": {
      "crewId": 1,
      "vehicleId": 1,
      "journalKes": -2000,
      "accrualKes": 3000,
      "owedKes": 1000,
      "todayTargetKes": 3000,
      "todayRemittedKes": 2000,
      "todayDeductedKes": 0
    },
    "history": [],
    "remittances": [
      {
        "id": 1,
        "receiptNo": "MR-000001",
        "amountKes": 2000,
        "method": "mpesa_prompt",
        "creditDate": "2026-11-16",
        "afterCloseFor": null,
        "isTest": false,
        "receivedAt": 1794808806000
      }
    ]
  }
}
```

## Costs, queries and approvals

### Record a cost

`POST /api/deductions`

Request body:

```json
{
  "forDate": "2026-11-16",
  "kind": "fuel",
  "amountKes": 1500,
  "reason": "Diesel on Ngong Road",
  "slipNo": "S-1042"
}
```

Response `201`:

```json
{
  "data": {
    "id": 1
  }
}
```

### Approve it

`POST /api/deductions/1/decide`

Request body:

```json
{
  "decision": "approve",
  "note": "Slip seen"
}
```

Response `200`:

```json
{
  "data": {
    "id": 1,
    "crewId": 1,
    "crewName": "Wanjala",
    "plate": "KZA 101A",
    "forDate": "2026-11-16",
    "kind": "fuel",
    "amountKes": 1500,
    "reason": "Diesel on Ngong Road",
    "slipNo": "S-1042",
    "status": "approved",
    "submittedAt": 1794808806000,
    "decidedAt": 1794808806000,
    "decisionNote": "Slip seen",
    "countedOn": "2026-11-16",
    "late": false
  }
}
```

### A manager cannot waive

`POST /api/waivers`

Request body:

```json
{
  "crewId": 1,
  "amountKes": 100,
  "reason": "Friend"
}
```

Response `403`:

```json
{
  "error": {
    "code": "forbidden",
    "message": "Your role (manager) cannot do that."
  }
}
```

## Closing days and the weekly statement

### Close the oldest open day

`POST /api/days/close`

Response `200` (the first of seven closes):

```json
{
  "data": [
    {
      "date": "2026-11-16",
      "early": false,
      "lines": 3,
      "targetKes": 5000,
      "remittedKes": 2000,
      "deductedKes": 1500,
      "waivedKes": 0,
      "carriedKes": 1500
    }
  ]
}
```

### Close again: days close once, in order

`POST /api/days/close`

Request body:

```json
{}
```

Response `422`:

```json
{
  "error": {
    "code": "unprocessable",
    "message": "A day that has not started cannot be closed.",
    "field": "date"
  }
}
```

### Settle the week

`POST /api/weeks/2026-11-22/settle`

Request body:

```json
{}
```

Response `200`:

```json
{
  "data": {
    "weekStart": "2026-11-16",
    "weekEnd": "2026-11-22",
    "days": ["2026-11-16", "2026-11-17", "..."],
    "closedDays": 7,
    "state": "settled",
    "version": 1,
    "checksum": "e0398fb25c7d653ac94476a291ec6aee551d32ffabc4a3a9776d59b45f11ac7c",
    "settledAt": 1795370400000,
    "reopenedAt": null,
    "reopenReason": "",
    "intact": true,
    "vehicles": [
      {
        "vehicleId": 1,
        "plate": "KZA 101A",
        "route": "Route A",
        "totals": {
          "targetKes": 18000,
          "adjustedKes": 0,
          "expectedKes": 18000,
          "remittedKes": 2000,
          "deductedKes": 1500,
          "waivedKes": 0,
          "carriedKes": 14500
        },
        "crews": [
          {
            "crewId": 1,
            "name": "Wanjala",
            "shareBp": 10000,
            "openingKes": 0,
            "closingKes": 14500,
            "totals": {
              "targetKes": 18000,
              "adjustedKes": 0,
              "expectedKes": 18000,
              "remittedKes": 2000,
              "deductedKes": 1500,
              "waivedKes": 0,
              "carriedKes": 14500
            },
            "days": [
              {
                "date": "2026-11-16",
                "targetKes": 3000,
                "adjustedKes": 0,
                "remittedKes": 2000,
                "deductedKes": 1500,
                "waivedKes": 0,
                "carriedKes": -500,
                "closingKes": -500,
                "vehicleStatus": "working"
              },
              {
                "date": "2026-11-17",
                "targetKes": 3000,
                "adjustedKes": 0,
                "remittedKes": 0,
                "deductedKes": 0,
                "waivedKes": 0,
                "carriedKes": 3000,
                "closingKes": 2500,
                "vehicleStatus": "working"
              },
              "..."
            ]
          }
        ]
      },
      {
        "vehicleId": 2,
        "plate": "KZA 102B",
        "route": "Route B",
        "totals": {
          "targetKes": 12000,
          "adjustedKes": 0,
          "expectedKes": 12000,
          "remittedKes": 0,
          "deductedKes": 0,
          "waivedKes": 0,
          "carriedKes": 12000
        },
        "crews": [
          {
            "crewId": 3,
            "name": "Akinyi",
            "shareBp": 6000,
            "openingKes": 0,
            "closingKes": 7200,
            "totals": {
              "targetKes": 7200,
              "adjustedKes": 0,
              "expectedKes": 7200,
              "remittedKes": 0,
              "deductedKes": 0,
              "waivedKes": 0,
              "carriedKes": 7200
            },
            "days": [
              {
                "date": "2026-11-16",
                "targetKes": 1200,
                "adjustedKes": 0,
                "remittedKes": 0,
                "deductedKes": 0,
                "waivedKes": 0,
                "carriedKes": 1200,
                "closingKes": 1200,
                "vehicleStatus": "working"
              },
              {
                "date": "2026-11-17",
                "targetKes": 1200,
                "adjustedKes": 0,
                "remittedKes": 0,
                "deductedKes": 0,
                "waivedKes": 0,
                "carriedKes": 1200,
                "closingKes": 2400,
                "vehicleStatus": "working"
              },
              "..."
            ]
          },
          {
            "crewId": 4,
            "name": "Barasa",
            "shareBp": 4000,
            "openingKes": 0,
            "closingKes": 4800,
            "totals": {
              "targetKes": 4800,
              "adjustedKes": 0,
              "expectedKes": 4800,
              "remittedKes": 0,
              "deductedKes": 0,
              "waivedKes": 0,
              "carriedKes": 4800
            },
            "days": [
              {
                "date": "2026-11-16",
                "targetKes": 800,
                "adjustedKes": 0,
                "remittedKes": 0,
                "deductedKes": 0,
                "waivedKes": 0,
                "carriedKes": 800,
                "closingKes": 800,
                "vehicleStatus": "working"
              },
              {
                "date": "2026-11-17",
                "targetKes": 800,
                "adjustedKes": 0,
                "remittedKes": 0,
                "deductedKes": 0,
                "waivedKes": 0,
                "carriedKes": 800,
                "closingKes": 1600,
                "vehicleStatus": "working"
              },
              "..."
            ]
          }
        ]
      }
    ],
    "totals": {
      "targetKes": 30000,
      "adjustedKes": 0,
      "expectedKes": 30000,
      "remittedKes": 2000,
      "deductedKes": 1500,
      "waivedKes": 0,
      "carriedKes": 26500
    },
    "deductions": [
      {
        "date": "2026-11-16",
        "crewName": "Wanjala",
        "plate": "KZA 101A",
        "label": "fuel",
        "amountKes": 1500,
        "note": "Diesel on Ngong Road"
      }
    ],
    "waivers": [],
    "adjustments": [],
    "lateRemittances": [],
    "history": [
      {
        "version": 1,
        "settledAt": 1795370400000,
        "reopenedAt": null,
        "reopenReason": ""
      }
    ]
  }
}
```

### The statement a crew member and the owner both read (abridged)

`GET /api/weeks/2026-11-22`

Response `200`:

```json
{
  "data": {
    "weekStart": "2026-11-16",
    "weekEnd": "2026-11-22",
    "days": ["2026-11-16", "2026-11-17", "..."],
    "closedDays": 7,
    "state": "settled",
    "version": 1,
    "checksum": "e0398fb25c7d653ac94476a291ec6aee551d32ffabc4a3a9776d59b45f11ac7c",
    "settledAt": 1795370400000,
    "reopenedAt": null,
    "reopenReason": "",
    "intact": true,
    "vehicles": [
      {
        "vehicleId": 1,
        "plate": "KZA 101A",
        "route": "Route A",
        "totals": {
          "targetKes": 18000,
          "adjustedKes": 0,
          "expectedKes": 18000,
          "remittedKes": 2000,
          "deductedKes": 1500,
          "waivedKes": 0,
          "carriedKes": 14500
        },
        "crews": [
          {
            "crewId": 1,
            "name": "Wanjala",
            "shareBp": 10000,
            "openingKes": 0,
            "closingKes": 14500,
            "totals": {
              "targetKes": 18000,
              "adjustedKes": 0,
              "expectedKes": 18000,
              "remittedKes": 2000,
              "deductedKes": 1500,
              "waivedKes": 0,
              "carriedKes": 14500
            },
            "days": [
              {
                "date": "2026-11-16",
                "targetKes": 3000,
                "adjustedKes": 0,
                "remittedKes": 2000,
                "deductedKes": 1500,
                "waivedKes": 0,
                "carriedKes": -500,
                "closingKes": -500,
                "vehicleStatus": "working"
              },
              {
                "date": "2026-11-17",
                "targetKes": 3000,
                "adjustedKes": 0,
                "remittedKes": 0,
                "deductedKes": 0,
                "waivedKes": 0,
                "carriedKes": 3000,
                "closingKes": 2500,
                "vehicleStatus": "working"
              },
              "..."
            ]
          }
        ]
      },
      {
        "vehicleId": 2,
        "plate": "KZA 102B",
        "route": "Route B",
        "totals": {
          "targetKes": 12000,
          "adjustedKes": 0,
          "expectedKes": 12000,
          "remittedKes": 0,
          "deductedKes": 0,
          "waivedKes": 0,
          "carriedKes": 12000
        },
        "crews": [
          {
            "crewId": 3,
            "name": "Akinyi",
            "shareBp": 6000,
            "openingKes": 0,
            "closingKes": 7200,
            "totals": {
              "targetKes": 7200,
              "adjustedKes": 0,
              "expectedKes": 7200,
              "remittedKes": 0,
              "deductedKes": 0,
              "waivedKes": 0,
              "carriedKes": 7200
            },
            "days": [
              {
                "date": "2026-11-16",
                "targetKes": 1200,
                "adjustedKes": 0,
                "remittedKes": 0,
                "deductedKes": 0,
                "waivedKes": 0,
                "carriedKes": 1200,
                "closingKes": 1200,
                "vehicleStatus": "working"
              },
              {
                "date": "2026-11-17",
                "targetKes": 1200,
                "adjustedKes": 0,
                "remittedKes": 0,
                "deductedKes": 0,
                "waivedKes": 0,
                "carriedKes": 1200,
                "closingKes": 2400,
                "vehicleStatus": "working"
              },
              "..."
            ]
          },
          {
            "crewId": 4,
            "name": "Barasa",
            "shareBp": 4000,
            "openingKes": 0,
            "closingKes": 4800,
            "totals": {
              "targetKes": 4800,
              "adjustedKes": 0,
              "expectedKes": 4800,
              "remittedKes": 0,
              "deductedKes": 0,
              "waivedKes": 0,
              "carriedKes": 4800
            },
            "days": [
              {
                "date": "2026-11-16",
                "targetKes": 800,
                "adjustedKes": 0,
                "remittedKes": 0,
                "deductedKes": 0,
                "waivedKes": 0,
                "carriedKes": 800,
                "closingKes": 800,
                "vehicleStatus": "working"
              },
              {
                "date": "2026-11-17",
                "targetKes": 800,
                "adjustedKes": 0,
                "remittedKes": 0,
                "deductedKes": 0,
                "waivedKes": 0,
                "carriedKes": 800,
                "closingKes": 1600,
                "vehicleStatus": "working"
              },
              "..."
            ]
          }
        ]
      }
    ],
    "totals": {
      "targetKes": 30000,
      "adjustedKes": 0,
      "expectedKes": 30000,
      "remittedKes": 2000,
      "deductedKes": 1500,
      "waivedKes": 0,
      "carriedKes": 26500
    },
    "deductions": [
      {
        "date": "2026-11-16",
        "crewName": "Wanjala",
        "plate": "KZA 101A",
        "label": "fuel",
        "amountKes": 1500,
        "note": "Diesel on Ngong Road"
      }
    ],
    "waivers": [],
    "adjustments": [],
    "lateRemittances": [],
    "history": [
      {
        "version": 1,
        "settledAt": 1795370400000,
        "reopenedAt": null,
        "reopenReason": ""
      }
    ]
  }
}
```

### The books check

`GET /api/books`

Response `200`:

```json
{
  "data": {
    "checks": [
      {
        "id": "balanced",
        "label": "Every journal entry balances",
        "ok": true,
        "detail": "20 entries, debits equal credits in each."
      },
      {
        "id": "balances",
        "label": "Each crew balance equals the sum of its journal entries",
        "ok": true,
        "detail": "4 crew members checked against the last closed day."
      },
      "..."
    ],
    "trialBalance": [
      {
        "account": "1000",
        "name": "Remittances received",
        "debit": 2000,
        "credit": 0
      },
      {
        "account": "1100",
        "name": "Owed by crews",
        "debit": 30000,
        "credit": 3500
      },
      "..."
    ]
  }
}
```

### Reopen is owner only, with a reason

`POST /api/weeks/2026-11-22/reopen`

Request body:

```json
{
  "reason": "Correcting a day after a query"
}
```

Response `200`:

```json
{
  "data": {
    "weekStart": "2026-11-16",
    "weekEnd": "2026-11-22",
    "days": ["2026-11-16", "2026-11-17", "..."],
    "closedDays": 7,
    "state": "reopened",
    "version": 1,
    "checksum": "e0398fb25c7d653ac94476a291ec6aee551d32ffabc4a3a9776d59b45f11ac7c",
    "settledAt": null,
    "reopenedAt": 1795370400000,
    "reopenReason": "Correcting a day after a query",
    "intact": true,
    "vehicles": [
      {
        "vehicleId": 1,
        "plate": "KZA 101A",
        "route": "Route A",
        "totals": {
          "targetKes": 18000,
          "adjustedKes": 0,
          "expectedKes": 18000,
          "remittedKes": 2000,
          "deductedKes": 1500,
          "waivedKes": 0,
          "carriedKes": 14500
        },
        "crews": [
          {
            "crewId": 1,
            "name": "Wanjala",
            "shareBp": 10000,
            "openingKes": 0,
            "closingKes": 14500,
            "totals": {
              "targetKes": 18000,
              "adjustedKes": 0,
              "expectedKes": 18000,
              "remittedKes": 2000,
              "deductedKes": 1500,
              "waivedKes": 0,
              "carriedKes": 14500
            },
            "days": [
              {
                "date": "2026-11-16",
                "targetKes": 3000,
                "adjustedKes": 0,
                "remittedKes": 2000,
                "deductedKes": 1500,
                "waivedKes": 0,
                "carriedKes": -500,
                "closingKes": -500,
                "vehicleStatus": "working"
              },
              {
                "date": "2026-11-17",
                "targetKes": 3000,
                "adjustedKes": 0,
                "remittedKes": 0,
                "deductedKes": 0,
                "waivedKes": 0,
                "carriedKes": 3000,
                "closingKes": 2500,
                "vehicleStatus": "working"
              },
              "..."
            ]
          }
        ]
      },
      {
        "vehicleId": 2,
        "plate": "KZA 102B",
        "route": "Route B",
        "totals": {
          "targetKes": 12000,
          "adjustedKes": 0,
          "expectedKes": 12000,
          "remittedKes": 0,
          "deductedKes": 0,
          "waivedKes": 0,
          "carriedKes": 12000
        },
        "crews": [
          {
            "crewId": 3,
            "name": "Akinyi",
            "shareBp": 6000,
            "openingKes": 0,
            "closingKes": 7200,
            "totals": {
              "targetKes": 7200,
              "adjustedKes": 0,
              "expectedKes": 7200,
              "remittedKes": 0,
              "deductedKes": 0,
              "waivedKes": 0,
              "carriedKes": 7200
            },
            "days": [
              {
                "date": "2026-11-16",
                "targetKes": 1200,
                "adjustedKes": 0,
                "remittedKes": 0,
                "deductedKes": 0,
                "waivedKes": 0,
                "carriedKes": 1200,
                "closingKes": 1200,
                "vehicleStatus": "working"
              },
              {
                "date": "2026-11-17",
                "targetKes": 1200,
                "adjustedKes": 0,
                "remittedKes": 0,
                "deductedKes": 0,
                "waivedKes": 0,
                "carriedKes": 1200,
                "closingKes": 2400,
                "vehicleStatus": "working"
              },
              "..."
            ]
          },
          {
            "crewId": 4,
            "name": "Barasa",
            "shareBp": 4000,
            "openingKes": 0,
            "closingKes": 4800,
            "totals": {
              "targetKes": 4800,
              "adjustedKes": 0,
              "expectedKes": 4800,
              "remittedKes": 0,
              "deductedKes": 0,
              "waivedKes": 0,
              "carriedKes": 4800
            },
            "days": [
              {
                "date": "2026-11-16",
                "targetKes": 800,
                "adjustedKes": 0,
                "remittedKes": 0,
                "deductedKes": 0,
                "waivedKes": 0,
                "carriedKes": 800,
                "closingKes": 800,
                "vehicleStatus": "working"
              },
              {
                "date": "2026-11-17",
                "targetKes": 800,
                "adjustedKes": 0,
                "remittedKes": 0,
                "deductedKes": 0,
                "waivedKes": 0,
                "carriedKes": 800,
                "closingKes": 1600,
                "vehicleStatus": "working"
              },
              "..."
            ]
          }
        ]
      }
    ],
    "totals": {
      "targetKes": 30000,
      "adjustedKes": 0,
      "expectedKes": 30000,
      "remittedKes": 2000,
      "deductedKes": 1500,
      "waivedKes": 0,
      "carriedKes": 26500
    },
    "deductions": [
      {
        "date": "2026-11-16",
        "crewName": "Wanjala",
        "plate": "KZA 101A",
        "label": "fuel",
        "amountKes": 1500,
        "note": "Diesel on Ngong Road"
      }
    ],
    "waivers": [],
    "adjustments": [],
    "lateRemittances": [],
    "history": [
      {
        "version": 1,
        "settledAt": 1795370400000,
        "reopenedAt": 1795370400000,
        "reopenReason": "Correcting a day after a query"
      }
    ]
  }
}
```

## Errors

### A crew member cannot reach a staff route

`GET /api/dashboard`

Response `403`:

```json
{
  "error": {
    "code": "forbidden",
    "message": "Your role (crew) cannot do that."
  }
}
```

### Validation names the field

`POST /api/remittances/cash`

Request body:

```json
{
  "crewId": 1,
  "amountKes": 12.5
}
```

Response `400`:

```json
{
  "error": {
    "code": "invalid",
    "message": "Enter a whole number of shillings, without cents.",
    "field": "amountKes"
  }
}
```
