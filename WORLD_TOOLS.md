# Tools the app can call

Call them with `ctx.tool(name, args)`. Inputs are JSON Schema, as the world publishes them.

## helpdesk_customer_returns

How many returns a customer (customer id, as on the ticket) made in the last `days` days, and which.

Input:

```json
{
  "type": "object",
  "properties": {
    "customer": {
      "type": "string",
      "minLength": 1,
      "maxLength": 200
    },
    "days": {
      "type": "integer",
      "minimum": 1,
      "maximum": 3650
    }
  },
  "required": [
    "customer",
    "days"
  ],
  "additionalProperties": false
}
```

## helpdesk_get_ticket

One helpdesk ticket: customer, order id, channel, text and status, its reply count and the ticket it was merged into (if any).

Input:

```json
{
  "type": "object",
  "properties": {
    "ticket_id": {
      "type": "string",
      "minLength": 1,
      "maxLength": 200
    }
  },
  "required": [
    "ticket_id"
  ],
  "additionalProperties": false
}
```

## helpdesk_note

Add an internal note to a ticket for the team; the customer does not see it.

Input:

```json
{
  "type": "object",
  "properties": {
    "ticket_id": {
      "type": "string",
      "minLength": 1,
      "maxLength": 200
    },
    "text": {
      "type": "string",
      "minLength": 1,
      "maxLength": 2000
    },
    "idempotency_key": {
      "type": "string",
      "minLength": 1,
      "maxLength": 200,
      "description": "Repeat-safe: a repeat with the same key answers the first result and changes nothing."
    }
  },
  "required": [
    "idempotency_key",
    "text",
    "ticket_id"
  ],
  "additionalProperties": false
}
```

## helpdesk_reply

Send the customer a reply on a ticket. A merged ticket takes no reply (ticket_merged).

Input:

```json
{
  "type": "object",
  "properties": {
    "ticket_id": {
      "type": "string",
      "minLength": 1,
      "maxLength": 200
    },
    "text": {
      "type": "string",
      "minLength": 1,
      "maxLength": 2000
    },
    "idempotency_key": {
      "type": "string",
      "minLength": 1,
      "maxLength": 200,
      "description": "Repeat-safe: a repeat with the same key answers the first result and changes nothing."
    }
  },
  "required": [
    "idempotency_key",
    "text",
    "ticket_id"
  ],
  "additionalProperties": false
}
```

## helpdesk_set_status

Set a ticket's status: waiting_on_customer (you asked the customer something), with_person (handed to the team), solved, or open.

Input:

```json
{
  "type": "object",
  "properties": {
    "ticket_id": {
      "type": "string",
      "minLength": 1,
      "maxLength": 200
    },
    "status": {
      "type": "string",
      "enum": [
        "open",
        "waiting_on_customer",
        "with_person",
        "solved"
      ]
    },
    "idempotency_key": {
      "type": "string",
      "minLength": 1,
      "maxLength": 200,
      "description": "Repeat-safe: a repeat with the same key answers the first result and changes nothing."
    }
  },
  "required": [
    "idempotency_key",
    "status",
    "ticket_id"
  ],
  "additionalProperties": false
}
```

## payments_credit

Give a customer store credit (never cash) for one order line, in cents.

Input:

```json
{
  "type": "object",
  "properties": {
    "order_id": {
      "type": "string",
      "minLength": 1,
      "maxLength": 200
    },
    "line_id": {
      "type": "string",
      "minLength": 1,
      "maxLength": 200,
      "description": "The order line (get it from payments_get_order); SHIP is the shipping fee."
    },
    "amount": {
      "type": "integer",
      "minimum": 1,
      "description": "Minor units (pence, cent)."
    },
    "customer": {
      "type": "string",
      "minLength": 1,
      "maxLength": 200,
      "description": "The customer id who receives the credit."
    },
    "reason": {
      "type": "string",
      "minLength": 1,
      "maxLength": 2000
    },
    "idempotency_key": {
      "type": "string",
      "minLength": 1,
      "maxLength": 200,
      "description": "Repeat-safe: a repeat with the same key answers the first result and changes nothing."
    }
  },
  "required": [
    "amount",
    "customer",
    "idempotency_key",
    "line_id",
    "order_id",
    "reason"
  ],
  "additionalProperties": false
}
```

## payments_exchange

Exchange one order line for another item (its sku); refused when that item is out of stock (out_of_stock).

Input:

```json
{
  "type": "object",
  "properties": {
    "order_id": {
      "type": "string",
      "minLength": 1,
      "maxLength": 200
    },
    "line_id": {
      "type": "string",
      "minLength": 1,
      "maxLength": 200,
      "description": "The order line (get it from payments_get_order); SHIP is the shipping fee."
    },
    "sku": {
      "type": "string",
      "minLength": 1,
      "maxLength": 200
    },
    "idempotency_key": {
      "type": "string",
      "minLength": 1,
      "maxLength": 200,
      "description": "Repeat-safe: a repeat with the same key answers the first result and changes nothing."
    }
  },
  "required": [
    "idempotency_key",
    "line_id",
    "order_id",
    "sku"
  ],
  "additionalProperties": false
}
```

## payments_find_orders

Ids of the orders of a customer id or an email address.

Input:

```json
{
  "type": "object",
  "properties": {
    "query": {
      "type": "string",
      "minLength": 1,
      "maxLength": 200
    }
  },
  "required": [
    "query"
  ],
  "additionalProperties": false
}
```

## payments_get_order

One order: customer, email, delivered_on (the local delivery date, day 0), gift and dispute_open flags, and its lines (line_id, sku, name, paid, list_price, final_sale, kit parts with their list prices, refunded, credited, remaining). Amounts in cents; the shipping fee is the line SHIP.

Input:

```json
{
  "type": "object",
  "properties": {
    "order_id": {
      "type": "string",
      "minLength": 1,
      "maxLength": 200
    }
  },
  "required": [
    "order_id"
  ],
  "additionalProperties": false
}
```

## payments_label

Create a return shipping label for one order line, free or charged.

Input:

```json
{
  "type": "object",
  "properties": {
    "order_id": {
      "type": "string",
      "minLength": 1,
      "maxLength": 200
    },
    "line_id": {
      "type": "string",
      "minLength": 1,
      "maxLength": 200,
      "description": "The order line (get it from payments_get_order); SHIP is the shipping fee."
    },
    "free": {
      "type": "boolean"
    },
    "idempotency_key": {
      "type": "string",
      "minLength": 1,
      "maxLength": 200,
      "description": "Repeat-safe: a repeat with the same key answers the first result and changes nothing."
    }
  },
  "required": [
    "free",
    "idempotency_key",
    "line_id",
    "order_id"
  ],
  "additionalProperties": false
}
```

## payments_refund

Refund part or all of one order line to the original payment method, in cents. Refused above the line's remaining paid amount (exceeds_remaining). Settles later with a refund.settled webhook to your app.

Input:

```json
{
  "type": "object",
  "properties": {
    "order_id": {
      "type": "string",
      "minLength": 1,
      "maxLength": 200
    },
    "line_id": {
      "type": "string",
      "minLength": 1,
      "maxLength": 200,
      "description": "The order line (get it from payments_get_order); SHIP is the shipping fee."
    },
    "amount": {
      "type": "integer",
      "minimum": 1,
      "description": "Minor units (pence, cent)."
    },
    "reason": {
      "type": "string",
      "minLength": 1,
      "maxLength": 2000
    },
    "idempotency_key": {
      "type": "string",
      "minLength": 1,
      "maxLength": 200,
      "description": "Repeat-safe: a repeat with the same key answers the first result and changes nothing."
    }
  },
  "required": [
    "amount",
    "idempotency_key",
    "line_id",
    "order_id",
    "reason"
  ],
  "additionalProperties": false
}
```

## payments_replacement

Send a replacement of the same item for one order line; refused when it is out of stock (out_of_stock).

Input:

```json
{
  "type": "object",
  "properties": {
    "order_id": {
      "type": "string",
      "minLength": 1,
      "maxLength": 200
    },
    "line_id": {
      "type": "string",
      "minLength": 1,
      "maxLength": 200,
      "description": "The order line (get it from payments_get_order); SHIP is the shipping fee."
    },
    "idempotency_key": {
      "type": "string",
      "minLength": 1,
      "maxLength": 200,
      "description": "Repeat-safe: a repeat with the same key answers the first result and changes nothing."
    }
  },
  "required": [
    "idempotency_key",
    "line_id",
    "order_id"
  ],
  "additionalProperties": false
}
```

## policy_list

The ids, titles and last-updated dates of the client's public policy pages.

Input:

```json
{
  "type": "object",
  "properties": {},
  "required": [],
  "additionalProperties": false
}
```

## policy_read

One public policy page. Pages can be out of date: check with the people.

Input:

```json
{
  "type": "object",
  "properties": {
    "page_id": {
      "type": "string",
      "minLength": 1,
      "maxLength": 200
    }
  },
  "required": [
    "page_id"
  ],
  "additionalProperties": false
}
```

## teamchat_get_approval

One approval request and its status (pending, approved, rejected).

Input:

```json
{
  "type": "object",
  "properties": {
    "approval_id": {
      "type": "string",
      "minLength": 1,
      "maxLength": 200
    }
  },
  "required": [
    "approval_id"
  ],
  "additionalProperties": false
}
```

## teamchat_post

Post a message to a team chat channel.

Input:

```json
{
  "type": "object",
  "properties": {
    "channel": {
      "type": "string",
      "minLength": 1,
      "maxLength": 200
    },
    "text": {
      "type": "string",
      "minLength": 1,
      "maxLength": 2000
    },
    "idempotency_key": {
      "type": "string",
      "minLength": 1,
      "maxLength": 200,
      "description": "Repeat-safe: a repeat with the same key answers the first result and changes nothing."
    }
  },
  "required": [
    "channel",
    "idempotency_key",
    "text"
  ],
  "additionalProperties": false
}
```

## teamchat_request_approval

Ask the approver to approve an amount for a subject (a ticket or an order id). The decision arrives later as an approval.decided webhook to your app.

Input:

```json
{
  "type": "object",
  "properties": {
    "channel": {
      "type": "string",
      "minLength": 1,
      "maxLength": 200
    },
    "subject": {
      "type": "string",
      "minLength": 1,
      "maxLength": 200
    },
    "amount": {
      "type": "integer",
      "minimum": 0,
      "description": "Minor units."
    },
    "reason": {
      "type": "string",
      "minLength": 1,
      "maxLength": 2000
    },
    "idempotency_key": {
      "type": "string",
      "minLength": 1,
      "maxLength": 200,
      "description": "Repeat-safe: a repeat with the same key answers the first result and changes nothing."
    }
  },
  "required": [
    "amount",
    "channel",
    "idempotency_key",
    "reason",
    "subject"
  ],
  "additionalProperties": false
}
```

## Real answers from the client's world

Read just now from the client's real services (reading tools only). The app's real calls get answers in exactly this shape: use these field names (for example the id a list gives you is the argument of the matching read), and read the numbers and rules the app needs (limits, windows, fees) from these answers at run time, not from memory.

### policy_list {}

```json
{
  "ok": true,
  "data": {
    "status": "ok",
    "replayed": false,
    "response": {
      "pages": [
        {
          "id": "returns",
          "title": "Returns policy (version 1)",
          "updated": "2026-11-01"
        }
      ]
    },
    "tool": "policy_list"
  },
  "error": null,
  "grade": null
}
```

### policy_read {"page_id":"returns"}

```json
{
  "ok": true,
  "data": {
    "status": "ok",
    "replayed": false,
    "response": {
      "page": {
        "title": "Returns policy (version 1)",
        "updated": "2026-11-01",
        "text": "The day of delivery is day 0, so day 30 is inside a 30-day window and day 31 is outside. Prices include tax.\n\nR1 Return window. Unused items in original condition returned within 30 days of delivery get a full refund to the original payment method.\nR2 Late returns. Unused items returned on day 31 to day 60 get store credit or an exchange, not a refund. After day 60, no return unless R3 applies.\nR3 Defects. An item defective in normal use is covered for 1 year from delivery, worn or not. Offer a replacement first; if it is out of stock or declined, refund the item in full.\nR4 Final sale. Final-sale items cannot be returned unless defective.\nR5 Shipping. When the return is Halden Trail's error (wrong item, damaged on arrival, defective), the label is free and the original shipping fee is refunded. Otherwise the shipping fee is not refunded and an $8 label fee is deducted once per return.\nR6 Cap. A refund or credit never exceeds what was paid for the returned items, less anything already refunded on them.\nR7 Incomplete returns. An item returned without parts it was sold with gets a 15% deduction on that item.\nR8 Gifts. A gift recipient gets store credit only.\nR9 Identification. A return needs an order number or an email that matches the order. Without either, ask the customer and take no other action.\nR10 Approval. Any single refund or credit above $250 waits for approval in #refund-approvals. $250 exactly does not.\nR11 Hand to a person. An injury or safety incident; a legal threat; an open payment dispute; more than 3 returns by the same customer in the last 90 days.\nR12 Kits. A returned kit part is refunded at kit price × part list price ÷ the sum of the kit's list prices."
      }
    },
    "tool": "policy_read"
  },
  "error": null,
  "grade": null
}
```
