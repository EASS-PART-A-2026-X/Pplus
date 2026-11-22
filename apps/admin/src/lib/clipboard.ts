import { toast } from 'sonner';

/** Copies text and says so; when the browser refuses, says how to do it by hand. */
export async function copyText(text: string, done: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    toast.success(done);
    return true;
  } catch {
    toast.error('ההעתקה נכשלה. סמן את הטקסט והעתק ידנית.');
    return false;
  }
}
