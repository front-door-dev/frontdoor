export function ItemCard({ name, onOpen }: { name: string; onOpen: () => void }) {
  return (
    <article>
      {name}
      <button type="button" onClick={onOpen}>
        Open item
      </button>
    </article>
  );
}
