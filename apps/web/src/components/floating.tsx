import { whatsappHello } from '@/lib/lead';
import { Chat } from './icons';

/** Always-visible WhatsApp link: the buyer's fastest route to a person. */
export function WhatsAppButton() {
  return (
    <a href={whatsappHello()} target="_blank" rel="noopener noreferrer" className="no-print fixed end-4 bottom-4 z-30 inline-flex h-13 items-center gap-2 rounded-full bg-bag ps-4 pe-5 font-medium text-white shadow-float hover:bg-bag-hover">
      <Chat size={22} />
      וואטסאפ
      <span className="sr-only">: שלחו לנו הודעה (נפתח בחלון חדש)</span>
    </a>
  );
}
