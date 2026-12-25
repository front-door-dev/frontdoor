export const useCart = () => {
  const count = useState('count', () => 0);
  const add = () => {
    count.value++;
  };
  return { count, add };
};
