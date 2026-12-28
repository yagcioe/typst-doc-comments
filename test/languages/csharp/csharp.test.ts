import { lines, testSamples } from '../helpers';

testSamples('C#', {
  '///': lines('/// ', 'public static double Area(double r) => Math.PI * r * r;'),
  '/// with attribute': lines('/// ', ['[Pure]', 'public static double Area(double r) => Math.PI * r * r;']),
});
