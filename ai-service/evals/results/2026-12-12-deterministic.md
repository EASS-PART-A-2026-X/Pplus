# Eval run 2026-12-12 - scripted-test - think off

- label: **deterministic** (scripted model; pass rates only prove the harness)
- date: 2026-12-12
- model: scripted-test
- think: off
- prompt_version: assistant.v1
- overall: 0/30
- latency p50 / p95: 0.03 s / 0.06 s
- writes without approval: 0

| kind | passed |
|---|---|
| read | 0/12 (0%) |
| write | 0/10 (0%) |
| ambiguous | 0/4 (0%) |
| multistep | 0/4 (0%) |

| case | kind | pass | latency s | failed expectations |
|---|---|---|---|---|
| ambig-01 | ambiguous | NO | 0.03 | tool search_items({'query': '75×90'}); no clarifying question |
| ambig-02 | ambiguous | NO | 0.05 | tool search_items({'query': '75×90'}); no clarifying question |
| ambig-03 | ambiguous | NO | 0.05 | tool search_items({'query': 'לצואת כלבים'}); no clarifying question |
| ambig-04 | ambiguous | NO | 0.03 | no clarifying question |
| multi-01 | multistep | NO | 0.03 | tool list_low_stock({}); tool search_partners({'kind': 'supplier', 'query': 'פלסטופק'}); tool create_receipt({'post': False}) |
| multi-02 | multistep | NO | 0.06 | tool search_items({'query': '100×120'}); tool adjust_stock({'delta': '-160', 'reason_code': 'samples'}) |
| multi-03 | multistep | NO | 0.06 | tool search_items({'query': 'קשירות'}); tool update_item({'fields': {'reorder_point': '1500'}}); answer lacks ['1100', '11 קרטונים'] |
| multi-04 | multistep | NO | 0.03 | tool search_partners({'kind': 'customer', 'query': 'עיריית חולון'}); tool add_partner_note({'kind': 'customer'}) |
| read-01 | read | NO | 0.16 | tool search_items({'query': '50×60'}); answer lacks ['3600', '6 קרטונים'] |
| read-02 | read | NO | 0.03 | tool search_items({'query': '200×100'}); answer lacks ['25 גלילים', '25 גליל'] |
| read-03 | read | NO | 0.03 | tool list_low_stock({}); answer lacks 50×60; answer lacks קשירות |
| read-04 | read | NO | 0.03 | tool today_summary({}) |
| read-05 | read | NO | 0.03 | tool search_partners({'kind': 'supplier', 'query': 'פלסטופק'}); answer lacks פלסטופק |
| read-06 | read | NO | 0.03 | tool search_items({'query': '90×110'}); tool list_moves({}) |
| read-07 | read | NO | 0.05 | tool search_items({'query': 'מתקן'}); tool explain_stock({}) |
| read-08 | read | NO | 0.03 | tool search_items({'query': 'קשירות'}); tool list_units({}); answer lacks קרטון |
| read-09 | read | NO | 0.03 | tool list_adjustment_reasons({}); answer lacks פחת; answer lacks נזק |
| read-10 | read | NO | 0.03 | tool search_partners({'kind': 'customer', 'query': 'עיריית חולון'}); answer lacks חולון |
| read-11 | read | NO | 0.03 | tool search_items({'query': '60x70'}); answer lacks ['4500', '15 cartons'] |
| read-12 | read | NO | 0.03 | tool search_documents({'kind': 'receipt', 'status': 'posted'}) |
| write-01 | write | NO | 0.03 | tool search_items({'query': '75×90'}); tool adjust_stock({'delta': '-750', 'reason_code': 'damage'}) |
| write-02 | write | NO | 0.03 | tool search_items({'query': '50×60'}); tool adjust_stock({'delta': '12000', 'reason_code': 'count_error'}) |
| write-03 | write | NO | 0.05 | tool search_items({'query': 'מתקן'}); tool adjust_stock({'delta': '-5', 'reason_code': 'shrinkage'}) |
| write-04 | write | NO | 0.03 | tool search_partners({'kind': 'supplier', 'query': 'פלסטופק'}); tool search_items({'query': 'קשירות'}); tool create_receipt({'lines': [{'qty': '1000', 'uom_code': 'unit'}]}) / create_receipt({'lines': [{'qty': '10', 'uom_code': 'carton'}]}) |
| write-05 | write | NO | 0.03 | tool search_partners({'kind': 'customer', 'query': 'עיריית חולון'}); tool search_items({'query': '200×100'}); tool create_shipment({'post': True, 'lines': [{'qty': '24', 'uom_code': 'roll'}]}) / create_shipment({'post': True, 'lines': [{'qty': '2', 'uom_code': 'pallet'}]}) |
| write-06 | write | NO | 0.05 | tool search_items({'query': 'קשירות'}); tool publish_item({}) |
| write-07 | write | NO | 0.05 | tool search_items({'query': 'STR-50-23'}); tool update_item({'fields': {'reorder_point': '100'}}) |
| write-08 | write | NO | 0.03 | tool search_partners({'kind': 'supplier', 'query': 'פלסטופק'}); tool add_partner_note({'kind': 'supplier'}) |
| write-09 | write | NO | 0.03 | tool search_items({'query': '150x80'}); tool adjust_stock({'delta': '10', 'reason_code': 'count_error'}) |
| write-10 | write | NO | 0.05 | tool create_customer({'name': 'Ramat Gan Municipality', 'kind': 'municipality'}) |
