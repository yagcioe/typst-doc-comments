import { block, testSamples } from '../helpers';

testSamples('CSS', {
  '/**': block('/**', ' * ', ' */', '.circle {'),
});
