import { lines, testSamples } from '../helpers';

testSamples('Elixir', {
  '#': lines('# ', 'def area(r), do: :math.pi() * r * r'),
});
