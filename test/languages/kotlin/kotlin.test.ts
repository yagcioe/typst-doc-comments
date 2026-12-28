import { block, testSamples } from '../helpers';

testSamples('Kotlin', {
  '/** with annotation': block('/**', ' * ', ' */', ['@JvmStatic', 'fun area(r: Double): Double = PI * r * r']),
});
