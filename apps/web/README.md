# Pplus web — the customer site

The public site of פלסט א.ע פלוס בע״מ. One page with one action: ask for a quote. Hebrew, RTL, statically generated with Next.js (App Router), styled with the tokens in [`docs/design/00-design-system.md`](../../docs/design/00-design-system.md).

It is deliberately smaller than [`docs/design/01-landing-page.md`](../../docs/design/01-landing-page.md): no catalog tables, basket, sector pages or tender kit. The owner asked for a minimal page a buyer can act on in seconds.

## Run it

Needs Node 20+.

```bash
cd apps/web
npm install
npm run images      # once: copies the product photos from the current site into public/images
npm run dev         # http://localhost:3001
```

| Script | What |
| --- | --- |
| `npm run dev` | Dev server on :3001 (the admin app keeps :3000) |
| `npm run build` / `npm start` | Production build, then serve it on :3001 |
| `npm run images` | Download the photos listed in `src/content/images.json` to `public/images/` |
| `npm run typecheck` | `tsc` only. After pages are added or removed, run `npm run build` first so `.next/types` is current |
| `npm test` | Unit tests for form validation and the request message |

## The page

| Section | Answers the buyer's question |
| --- | --- |
| Hero | What do you make? One headline, one primary button, the ISO mark |
| Proof strip | Can I trust you? Since 1998, ISO 9001:2015, any size, nationwide |
| Products | Do you have mine? Twelve photo cards; tapping one fills the request with that product |
| How to order | What happens next? Three steps, and who the business supplies |
| Quote | Three fields, or phone / WhatsApp / email |

Two controls float on every page: the accessibility menu (bottom start) and a WhatsApp link (bottom end). `/accessibility` is the accessibility statement.

## Content

- `src/content/site.ts` — name, phones, email, address, WhatsApp number. **The WhatsApp number is the office line and must be confirmed**; opening hours, a response-time promise and the accessibility coordinator are `null` (hidden) until the owners supply them.
- `src/content/products.ts` — the product families and who the business supplies.
- `src/content/images.json` — the photos, by their names on the current site.

Photos are the business's own. Before `npm run images` they load from the current site's addresses; after it, from `public/images/`. Run it before the old site is taken down. They are 450×300, enough for the cards; new photography would let the hero use one large image.

## Quote requests

`POST /api/v1/public/leads` does not exist in the backend yet. Until `NEXT_PUBLIC_LEADS_URL` is set, the form opens a pre-written WhatsApp message or email. Once the endpoint exists, set the variable (and add `http://localhost:3001` to the backend's `CORS_ORIGINS`); WhatsApp and email then appear only if the POST fails.

## Accessibility

The page is built to IS 5568 / WCAG 2.1 AA: semantic landmarks, visible focus, 4.5:1 text contrast, 44 px targets, labels on every field, reduced-motion support. The accessibility menu adds text size, high contrast, link highlighting, a plain font, text spacing and stopping animations, saved per device. Sizes are in `rem` so the text-size control scales the whole page.

The menu and the statement are what Israeli sites customarily publish, but they are not legal cover by themselves: the statement should name an accessibility coordinator, and an audit by a licensed accessibility consultant is what establishes conformance.

## Rules worth knowing before editing

- **Dimensions never flip.** `75×90` inside Hebrew text renders as `90×75` unless isolated: use the `ltr()` helper in content strings and `<span dir="ltr" className="ltr">` in markup.
- **Logical properties only** (`ms-*`, `ps-*`, `start-*`). No `left`/`right`.
- **Tokens only.** Colours come from `globals.css` `@theme`; control borders use `--color-control`.
- **One primary action.** New sections should lead to the quote form, not to another page.
