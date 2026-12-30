import './tasks.css';
import { useRoute } from 'wouter';
import { TaskList } from './List';
import { part } from '../../ui/part';

const TaskPage = part(() => import('./Task'), 'TaskPage');

export default function Page() {
  const [open, params] = useRoute('/tasks/:id');
  return open ? <TaskPage key={params.id} id={params.id} /> : <TaskList />;
}
