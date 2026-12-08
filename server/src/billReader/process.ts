// Runs as its own process: reading a picture takes seconds of full work, and a broken file must not stop the shop.
import { readBill } from './read.ts';
import { BillError } from './pdf.ts';

process.on('disconnect', () => process.exit(0));
process.on('message', async (m: any) => {
  if (m?.type !== 'read') return;
  const send = (x: object) => process.send?.({ id: m.id, ...x });
  try {
    const reading = await readBill(m.files, m.suppliers, (text, part) => send({ type: 'progress', text, part }));
    send({ type: 'done', reading });
  } catch (err: any) {
    if (!(err instanceof BillError)) console.error('Bill reader:', err);
    send({ type: 'failed', error: err instanceof BillError ? err.message : 'This bill could not be read. Please try another file.' });
  }
});
