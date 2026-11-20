import { Link } from 'react-router';
import { EmptyState } from '@/components/ui';

export function NotFound() {
  return (
    <div className="mx-auto max-w-[720px] pt-10">
      <h1 className="mb-4 text-title-l font-semibold">הדף לא נמצא</h1>
      <EmptyState
        text="הכתובת לא קיימת או שהיכולת שהיא שייכת לה כבויה בהגדרות."
        action={
          <Link to="/today" className="inline-flex h-10 items-center rounded-s bg-bag px-4 text-[14px] font-medium text-white">
            חזרה להיום
          </Link>
        }
      />
    </div>
  );
}
