import { block, testSamples } from '../helpers';

testSamples('Objective-C', {
  '/**': block('/**', ' * ', ' */', '- (double)area:(double)r;'),
});
