// Какой звонок сейчас показывать. Отдельно от карточки, чтобы связь с сервером не зависела от её вида.
import { create } from 'zustand';

export const useCall = create<{ id: string | null }>(() => ({ id: null }));
export const showCall = (id: string) => useCall.setState({ id });
export const hideCall = () => useCall.setState({ id: null });
