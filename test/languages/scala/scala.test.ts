import { block, testSamples } from '../helpers';

testSamples('Scala', {
  '/**': block('/**', '  * ', '  */', 'def area(r: Double): Double = math.Pi * r * r'),
});
