import { lines, testSamples } from '../helpers';

testSamples('Swift', {
  '/// with attribute': lines('/// ', ['@inlinable', 'func area(r: Double) -> Double {']),
});
