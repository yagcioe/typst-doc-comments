import { lines, testSamples } from '../helpers';

testSamples('F#', {
  '///': lines('/// ', 'let area r = Math.PI * r * r'),
});
