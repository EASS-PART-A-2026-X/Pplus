import { Maximize2, Minimize2, Warehouse } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate } from 'react-router';
import { ConfirmDialog } from '@/components/overlay';
import { Button, IconButton } from '@/components/ui';
import { LoadingView, useOpenShipment } from '@/features/shipping/loading-view';
import { useYardData } from '@/features/shipping/yard-trucks';
import type { SceneCallbacks } from '@/features/warehouse/scene';
import { useHostedScene } from '@/features/warehouse/scene-host';
import { useWorld, type World } from '@/features/warehouse/use-world';
import '@/features/warehouse/warehouse.css';
import type { ShipmentDraftApi } from './use-shipment-draft';

/*
 * The shipment editor's window into the warehouse: the same scene as /warehouse, starting inside this
 * shipment's truck. "מחסן" flies out to the overview, where the other shipments' trucks are shown but
 * not editable; the expand button shows the same scene full screen (the canvas moves, it is not rebuilt).
 * The lines, the panel and the forklifts all follow the editor's own state, passed in as `draft`.
 */

const NO_CALLBACKS: SceneCallbacks = { onPick: () => {}, onHover: () => {}, validate: () => null, onDragEnd: () => {}, onDragState: () => {} };

export interface ShipmentWorldProps {
  documentId: string | undefined;
  draft: ShipmentDraftApi;
  /** The truck being loaded (the editor's own state). */
  truckId: string | null;
  onTruck: (vehicleId: string) => void;
  /** Phones: a 200 px preview card, with a button for the full experience. */
  phone: boolean;
}

/** A light, static picture of the loading yard (no WebGL): two docks, a truck with its pallets, a forklift. */
function YardPreview() {
  return (
    <svg data-testid="yard-preview" aria-hidden viewBox="0 0 220 84" className="h-[84px] w-[220px] shrink-0 text-ink-3" fill="none" stroke="currentColor" strokeWidth="1.5">
      <rect x="1" y="1" width="218" height="82" rx="8" className="fill-mist stroke-line" />
      <path d="M12 70h196" className="stroke-line-strong" strokeDasharray="4 4" />
      <rect x="14" y="14" width="22" height="46" rx="2" className="fill-paper stroke-line-strong" />
      <rect x="46" y="14" width="22" height="46" rx="2" className="fill-paper stroke-line-strong" />
      <rect x="92" y="22" width="104" height="34" rx="3" className="fill-paper" />
      <rect x="170" y="30" width="26" height="26" rx="3" className="fill-paper" />
      {[0, 1, 2].map((i) => (
        <rect key={i} x={98 + i * 22} y="28" width="18" height="22" rx="2" className="fill-bag-tint stroke-bag" />
      ))}
      <circle cx="112" cy="60" r="5" className="fill-ink-3" />
      <circle cx="176" cy="60" r="5" className="fill-ink-3" />
      <path d="M54 26v26M62 26v26" strokeWidth="1" />
    </svg>
  );
}

export function ShipmentWorld(p: ShipmentWorldProps) {
  const world = useWorld(Boolean(p.documentId));
  const [inTruck, setInTruck] = useState(true);
  const [full, setFull] = useState(false);
  const [other, setOther] = useState<string | null>(null);
  const navigate = useNavigate();
  const { documentId, onTruck } = p;

  const open = useCallback(
    (id: string, vehicleId: string) => {
      if (id === documentId) {
        onTruck(vehicleId);
        setInTruck(true);
      } else setOther(id); // a neighbour's truck is read-only here: offer to go to its shipment
    },
    [documentId, onTruck],
  );

  if (!documentId) {
    return (
      <section aria-label="המחסן" className="flex flex-wrap items-center gap-4 rounded-m border border-dashed border-line-strong px-4 py-3 text-[13.5px] text-ink-2">
        <YardPreview />
        <p className="min-w-[200px] flex-1">
          <Warehouse className="me-1.5 mb-0.5 inline size-4 text-ink-3" aria-hidden />
          <span className="font-medium text-ink">העמסה למשאיות</span> תיפתח כאן ברגע שהטיוטה תישמר: בחר לקוח והוסף שורה עם כמות.
        </p>
      </section>
    );
  }
  const frame = (
    <SceneFrame
      key={full ? 'full' : 'inline'}
      {...p}
      documentId={documentId}
      world={world}
      full={full}
      preview={p.phone && !full}
      inTruck={inTruck}
      onFly={setInTruck}
      onFull={(f) => {
        setFull(f);
        // The phone's 200 px preview always shows the truck: it has no controls to fly back in with.
        if (!f && p.phone) setInTruck(true);
      }}
      onOpen={open}
    />
  );
  return (
    <section aria-label="המחסן" className="relative">
      <div className={p.phone ? 'h-[200px] min-h-[200px]' : 'h-[min(640px,80dvh)] min-h-[460px]'}>
        {full ? <div className="h-full rounded-l border border-line bg-mist" aria-hidden /> : frame}
      </div>
      {full && createPortal(<div className="fixed inset-0 z-[60] bg-mist" role="dialog" aria-label="המחסן במסך מלא">{frame}</div>, document.body)}
      <ConfirmDialog
        open={other !== null}
        onOpenChange={(o) => !o && setOther(null)}
        title="לפתוח את המשלוח הזה?"
        body="המשאית שייכת למשלוח אחר, ואי אפשר לערוך אותו מכאן. נעבור למסך שלו; שינויים במשלוח הנוכחי נשמרים אוטומטית."
        confirm="פתח את המשלוח"
        onConfirm={() => {
          const id = other;
          setOther(null);
          setFull(false);
          if (id) navigate(`/documents/${id}`);
        }}
      />
    </section>
  );
}

interface FrameProps extends ShipmentWorldProps {
  documentId: string;
  world: World | null;
  full: boolean;
  preview: boolean;
  inTruck: boolean;
  onFly: (inTruck: boolean) => void;
  onFull: (full: boolean) => void;
  onOpen: (documentId: string, vehicleId: string) => void;
}

function SceneFrame(p: FrameProps) {
  const { world, documentId, draft, truckId, full, preview, inTruck, onTruck } = p;
  const hostRef = useRef<HTMLDivElement>(null);
  const [failed, setFailed] = useState(false);
  const scene = useHostedScene(hostRef, NO_CALLBACKS, () => setFailed(true));

  useEffect(() => {
    if (!scene || !world) return;
    scene.setData(world.layout, world.stock, world.items, world.lowIds);
    // The same canvas travels between /warehouse and this frame: tests (and people) can tell it is one scene.
    hostRef.current?.querySelector('canvas')?.setAttribute('data-testid', 'warehouse-canvas');
  }, [scene, world]);

  // A draft with no ramp yet gets the first free one, as when it is opened from the map.
  const yard = useYardData(world?.locationId);
  const asked = useRef('');
  const go = useCallback((_d: string, v: string) => onTruck(v), [onTruck]);
  const openShipment = useOpenShipment(world?.layout ?? null, world?.locationId, go);
  const editable = draft.doc?.status === 'draft';
  useEffect(() => {
    if (!world || !yard.ready || !editable || !truckId || asked.current === documentId) return; // no truck in the fleet: nothing to place
    asked.current = documentId;
    if (!yard.rows.some((r) => r.document_id === documentId)) void openShipment(documentId, truckId);
  }, [world, yard.ready, yard.rows, editable, documentId, truckId, openShipment]);

  // Esc closes the full-screen frame once the camera is out of the truck (inside, it flies out first).
  const { onFull } = p;
  useEffect(() => {
    if (!full) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented && !inTruck) onFull(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [full, inTruck, onFull]);

  return (
    <div className="wh-stage h-full w-full" data-testid="shipment-world">
      <div ref={hostRef} className="wh-host" style={preview ? { pointerEvents: 'none' } : undefined} />
      {failed && (
        <p className="absolute inset-0 grid place-items-center p-4 text-center text-[14px] text-ink-2">
          התצוגה התלת־ממדית אינה זמינה בדפדפן הזה. אפשר להמשיך לערוך בטבלת השורות.
        </p>
      )}
      {scene && world && (
        <LoadingView
          scene={scene}
          documentId={inTruck && truckId ? documentId : null}
          vehicleId={inTruck ? truckId : null}
          ownDocumentId={documentId}
          draft={draft}
          layout={world.layout}
          locationId={world.locationId}
          stock={world.stock}
          mode="editor"
          compact={p.phone}
          preview={preview}
          onLeave={() => p.onFly(false)}
          onOpen={p.onOpen}
        />
      )}
      {preview ? (
        <Button variant="primary" className="absolute end-3 bottom-3 z-30" onClick={() => onFull(true)}>
          <Maximize2 className="size-4" aria-hidden />
          מסך מלא
        </Button>
      ) : (
        <div className="absolute end-3 top-3 z-30 flex items-center gap-2">
          {inTruck && (
            <Button variant="secondary" onClick={() => p.onFly(false)}>
              <Warehouse className="size-4" aria-hidden />
              מחסן
            </Button>
          )}
          <IconButton label={full ? 'צא ממסך מלא' : 'הרחב למסך מלא'} onClick={() => onFull(!full)}>
            {full ? <Minimize2 className="size-[18px]" /> : <Maximize2 className="size-[18px]" />}
          </IconButton>
        </div>
      )}
    </div>
  );
}
