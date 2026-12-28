import { lines, testSamples } from '../helpers';

testSamples('Zig', {
  '///': lines('/// ', 'pub fn area(r: f64) f64 {'),
});
