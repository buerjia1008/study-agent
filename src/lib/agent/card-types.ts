export type CardKind =
  | "homework" | "assessment" | "course" | "file" | "wrong"
  | "announcement" | "notification" | "class" | "event";

export type CardRef = {
  kind: CardKind;
  id: string;
  page?: number;
};

export type ActionCard = CardRef & {
  key: string;
  title: string;
  course_id?: string | null;
  course_name?: string;
  description?: string;
  due_at?: string | null;
  time_label?: string;
  status: string;
  tone: "todo" | "warning" | "done" | "neutral" | "danger";
  action: string;
  link: string;
  pending?: boolean;
  unavailable?: boolean;
  priority?: number;
};

export type CardListLink = { label: string; link: string };

export type CardsData = {
  cards: ActionCard[];
  total: number;
  lists: CardListLink[];
};

export const CARD_KINDS: CardKind[] = [
  "homework", "assessment", "course", "file", "wrong",
  "announcement", "notification", "class", "event",
];

export function cardKey(ref: CardRef): string {
  return `${ref.kind}:${ref.id}`;
}
