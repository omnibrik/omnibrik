import '@xyflow/react/dist/base.css';
import './builder.css';
import { useRoute } from 'wouter';
import { part } from '../../ui/part';

const Builder = part(() => import('./builder/Builder'), 'Builder');
const ProcessList = part(() => import('./List'), 'ProcessList');

export default function Page() {
  const [open, params] = useRoute('/processes/:id');
  return open ? <Builder key={params.id} id={params.id} /> : <ProcessList />;
}
