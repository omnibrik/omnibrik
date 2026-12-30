import { TriangleAlert } from 'lucide-react';
import type { ReactNode } from 'react';

/** Чем грозит выбранное. Выбрать можно, но при сохранении система попросит подтвердить, что это вы. */
export const Risk = ({ children }: { children: ReactNode }) => <p className="ps-risk"><TriangleAlert size={16} aria-hidden="true" /> <span>{children}</span></p>;
