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
