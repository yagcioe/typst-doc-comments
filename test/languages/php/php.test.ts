import { block, testSamples } from '../helpers';

testSamples('PHP', {
  '/** with attribute': block('/**', ' * ', ' */', ['#[Pure]', 'function area(float $r): float {']),
});
