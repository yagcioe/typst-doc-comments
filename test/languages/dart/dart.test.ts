import { lines, testSamples } from '../helpers';

testSamples('Dart', {
  '///': lines('/// ', 'double area(double r) => pi * r * r;'),
});
