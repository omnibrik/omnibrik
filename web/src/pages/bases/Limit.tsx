// Плашка о пределе просмотров: строки, которые успели прийти, остаются на экране.
import { ShieldAlert } from 'lucide-react';
import './bases.css';

export const LimitBar = ({ text }: { text: string | null | undefined }) => (text ? <p className="limit-bar" role="status"><ShieldAlert size={16} aria-hidden="true" /> <span>{text}</span></p> : null);
