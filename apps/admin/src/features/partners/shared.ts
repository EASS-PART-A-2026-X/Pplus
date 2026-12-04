import type { Customer, Supplier } from '@/api/client';
import type { PartnerKind } from '@/features/partners/data';

export type Kind = PartnerKind;
export type Partner = Customer | Supplier;

/** Customers who ordered before but not in this many days are "dormant" (PRT-6). */
export const DORMANT_DAYS = 60;
/** Below this many customers the header leads with "new customer" and keeps "new shipment" as the quieter action. */
export const FEW_CUSTOMERS = 5;
export const DORMANT_LABEL = `לא הזמין ${DORMANT_DAYS}+ יום`;

export const byName = (a: Partner, b: Partner) => a.name.localeCompare(b.name, 'he');
export const primaryContact = (p: Partner) => p.contacts.find((x) => x.is_primary) ?? p.contacts[0];
