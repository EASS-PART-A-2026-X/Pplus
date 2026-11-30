import type { MouseEvent, ReactNode } from 'react';
import { Button, EmptyState, ErrorState, Skeleton } from '@/components/ui';
import { cx } from '@/lib/cx';

export type LedgerColumn<R> = {
  id: string;
  header: ReactNode;
  num?: boolean;
  /** Header and cells. */
  className?: string;
  title?: string;
  cell: (row: R) => ReactNode;
  cellClassName?: (row: R) => string | false | undefined;
};

/** One run of consecutive rows under one day heading. */
type Group<R> = { key: string; rows: R[] };

function groupByDay<R>(rows: readonly R[], dayOf: (r: R) => string): Group<R>[] {
  const out: Group<R>[] = [];
  for (const r of rows) {
    const key = dayOf(r);
    const last = out[out.length - 1];
    if (last && last.key === key) last.rows.push(r);
    else out.push({ key, rows: [r] });
  }
  return out;
}

/**
 * The ledger's table, grouped by day: on a wide screen the day is a column whose label stays in
 * view while its rows scroll by (a cell spanning the day's rows); on a phone each row is a compact
 * two-line entry and the day is a strip above the first one. Every data row is one `tbody tr`, so
 * the day headings never count as rows.
 */
export function LedgerTable<R>({
  label,
  rows,
  rowKey,
  dayOf,
  dayLabel,
  columns,
  phone,
  phoneCell,
  rowClassName,
  onRowClick,
  loading,
  error,
  onRetry,
  empty,
  noResults,
  filtered,
  onClear,
  minWidth = 880,
}: {
  label: string;
  rows: readonly R[] | undefined;
  rowKey: (r: R) => string;
  /** The day a row belongs to; consecutive rows with the same key share a heading. */
  dayOf: (r: R) => string;
  dayLabel: (key: string) => { date: ReactNode; name: ReactNode };
  columns: LedgerColumn<R>[];
  phone: boolean;
  phoneCell: (r: R) => ReactNode;
  rowClassName?: (r: R) => string | false | undefined;
  /** Rows that do something when clicked anywhere (a document folds open). */
  onRowClick?: (r: R) => (() => void) | undefined;
  loading?: boolean;
  error?: unknown;
  onRetry?: () => void;
  empty: ReactNode;
  noResults: ReactNode;
  filtered: boolean;
  onClear: () => void;
  minWidth?: number;
}) {
  if (error) return <ErrorState error={error} onRetry={onRetry} />;
  if (!loading && rows && !rows.length)
    return filtered ? (
      <EmptyState text={noResults} action={<Button onClick={onClear}>נקה סינון</Button>} />
    ) : (
      <EmptyState text={empty} />
    );

  // A click on a link or a button inside the row does its own thing.
  const rowClick = (r: R) => {
    const run = onRowClick?.(r);
    if (!run) return undefined;
    return (e: MouseEvent) => {
      if ((e.target as HTMLElement).closest('a, button, input')) return;
      run();
    };
  };

  if (phone) {
    return (
      <div aria-busy={loading || undefined}>
        {/* Fixed layout: a long line truncates inside the screen instead of widening the table. */}
        <table className="dt table-fixed" aria-label={label}>
          <thead className="sr-only">
            <tr>
              <th scope="col">תנועה</th>
            </tr>
          </thead>
          <tbody>
            {loading || !rows
              ? Array.from({ length: 6 }, (_, i) => (
                  <tr key={i}>
                    <td className="!h-auto !px-1 !py-3">
                      <Skeleton className="h-4 w-2/3" />
                      <Skeleton className="mt-2 h-3.5 w-1/2" />
                    </td>
                  </tr>
                ))
              : groupByDay(rows, dayOf).flatMap((g) =>
                  g.rows.map((r, i) => {
                    const click = rowClick(r);
                    const day = i === 0 ? dayLabel(g.key) : null;
                    return (
                      <tr key={rowKey(r)} data-row data-href={click ? true : undefined} onClick={click} className={cx(rowClassName?.(r))}>
                        <td className="!h-auto !p-0">
                          {day && (
                            <div data-testid="day-heading" className="flex items-baseline gap-2 border-b border-line bg-mist px-3 py-1.5 text-[12.5px] text-ink-2">
                              <span className="font-semibold text-ink">{day.name}</span>
                              <span className="tnum">{day.date}</span>
                            </div>
                          )}
                          <div className="px-1 py-3">{phoneCell(r)}</div>
                        </td>
                      </tr>
                    );
                  }),
                )}
          </tbody>
        </table>
      </div>
    );
  }

  const head = (
    <thead className="xl:[&_th]:top-16">
      <tr>
        <th scope="col" className="w-[136px]">
          תאריך
        </th>
        {columns.map((c) => (
          <th key={c.id} scope="col" title={c.title} className={cx(c.num && 'num', c.className)}>
            {c.header}
          </th>
        ))}
      </tr>
    </thead>
  );

  return (
    <div className="overflow-x-auto xl:overflow-x-clip" aria-busy={loading || undefined}>
      <table className="dt" style={{ minWidth }} aria-label={label}>
        {head}
        <tbody>
          {loading || !rows
            ? Array.from({ length: 6 }, (_, i) => (
                <tr key={i}>
                  <td>
                    <Skeleton className="h-4 w-14" />
                  </td>
                  {columns.map((c) => (
                    <td key={c.id} className={cx(c.num && 'num', c.className)}>
                      <Skeleton className={cx('h-4', c.num ? 'ms-auto w-14' : 'w-3/4')} />
                    </td>
                  ))}
                </tr>
              ))
            : groupByDay(rows, dayOf).flatMap((g) =>
                g.rows.map((r, i) => {
                  const last = i === g.rows.length - 1;
                  const click = rowClick(r);
                  const day = i === 0 ? dayLabel(g.key) : null;
                  return (
                    <tr key={rowKey(r)} data-row data-href={click ? true : undefined} onClick={click} className={cx('group', rowClassName?.(r))}>
                      {day && (
                        <td
                          rowSpan={g.rows.length}
                          data-testid="day-heading"
                          className="!h-auto !border-line-strong bg-paper !py-0 !align-top"
                        >
                          {/* Stays below the sticky header while the day's rows scroll by. */}
                          <div className="flex flex-wrap items-baseline gap-x-1.5 pt-3.5 pb-3 leading-5 xl:sticky xl:top-[calc(4rem+38px)]">
                            <span className="tnum text-[14px] font-semibold text-ink">{day.date}</span>
                            <span className="text-[12.5px] whitespace-nowrap text-ink-3">{day.name}</span>
                          </div>
                        </td>
                      )}
                      {columns.map((c) => (
                        <td
                          key={c.id}
                          data-col={c.id}
                          className={cx(c.num && 'num', c.className, c.cellClassName?.(r), last && '!border-line-strong')}
                        >
                          {c.cell(r)}
                        </td>
                      ))}
                    </tr>
                  );
                }),
              )}
        </tbody>
      </table>
    </div>
  );
}
