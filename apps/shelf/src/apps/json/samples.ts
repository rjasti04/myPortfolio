/** The page's own examples. They are the only documents it ever shows unasked. */

export const SAMPLE = `{ team: 'Platform', active: true, headcount: 4,
  "members": [
    { "id": 1, "name": "Ada", "price": 120, },
    { "id": 2, "name": "Alan", "price": 80 },
    { "id": 3, "name": "Grace", "price": 45, "onCall": true }
  ],
  "address": { "city": "London", "zip": "00123" }
}`;

/** What a Compare step sets against the sample, until the visitor brings a document. */
export const OTHER_SAMPLE = `{
  "team": "Platform",
  "active": false,
  "headcount": 3,
  "members": [
    { "id": 1, "name": "Ada", "price": 95 },
    { "id": 2, "name": "Alan", "price": 80 }
  ],
  "address": { "zip": "00123", "city": "London" }
}`;

export const EXAMPLE_QUERIES = ["members[0].name", "$..price", "members.filter(price > 50)"];
