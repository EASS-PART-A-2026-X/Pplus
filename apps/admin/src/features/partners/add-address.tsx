import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { toast } from 'sonner';
import { api, ApiError, unwrap, type Customer } from '@/api/client';
import { qk } from '@/api/hooks';
import { Modal, ModalClose } from '@/components/overlay';
import { Button, Field, Input } from '@/components/ui';

type Address = Customer['addresses'][number];

/** One delivery address added to a customer (the first one becomes the default). */
export function AddAddressDialog({ customer, open, onOpenChange }: { customer: Customer; open: boolean; onOpenChange: (o: boolean) => void }) {
  const qc = useQueryClient();
  const [street, setStreet] = useState('');
  const [city, setCity] = useState('');
  const [label, setLabel] = useState('');
  const [tried, setTried] = useState(false);

  const save = useMutation({
    mutationFn: () => {
      const next: Address = { street: street.trim(), city: city.trim(), label: label.trim() || null, zip: null, is_default: customer.addresses.length === 0 };
      return unwrap(
        api.PATCH('/api/v1/customers/{customer_id}', {
          params: { path: { customer_id: customer.id } },
          body: { addresses: [...customer.addresses, next] } as never,
        }),
      );
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: qk.customers });
      qc.invalidateQueries({ queryKey: ['audit', 'customer', customer.id] });
      toast.success('הכתובת נשמרה');
      setStreet('');
      setCity('');
      setLabel('');
      setTried(false);
      onOpenChange(false);
    },
    onError: (e) => toast.error(e instanceof ApiError ? e.userMessage : 'השמירה נכשלה.'),
  });

  const submit = () => {
    if (save.isPending) return;
    if (!street.trim() || !city.trim()) {
      setTried(true);
      document.getElementById(street.trim() ? 'a-city' : 'a-street')?.focus();
      return;
    }
    save.mutate();
  };

  return (
    <Modal open={open} onOpenChange={onOpenChange} title={`כתובת למשלוח ל${customer.name}`}>
      <form
        className="grid gap-4 sm:grid-cols-2"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <Field label="רחוב ומספר" htmlFor="a-street" required error={tried && !street.trim() ? 'הזן רחוב' : undefined}>
          <Input id="a-street" value={street} onChange={(e) => setStreet(e.target.value)} invalid={tried && !street.trim()} />
        </Field>
        <Field label="עיר" htmlFor="a-city" required error={tried && !city.trim() ? 'הזן עיר' : undefined}>
          <Input id="a-city" value={city} onChange={(e) => setCity(e.target.value)} invalid={tried && !city.trim()} />
        </Field>
        <Field label="שם לכתובת" htmlFor="a-label" hint="למשל: מחסן, משרד" className="sm:col-span-2">
          <Input id="a-label" value={label} onChange={(e) => setLabel(e.target.value)} />
        </Field>
        <div className="flex items-center justify-end gap-2 sm:col-span-2">
          <ModalClose asChild>
            <Button type="button" variant="quiet">
              ביטול
            </Button>
          </ModalClose>
          <Button type="submit" variant="primary" loading={save.isPending}>
            שמור כתובת
          </Button>
        </div>
      </form>
    </Modal>
  );
}
