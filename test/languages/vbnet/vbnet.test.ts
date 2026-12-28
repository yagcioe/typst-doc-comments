import { lines, testSamples } from '../helpers';

testSamples('VB.NET', {
  "'''": lines("''' ", 'Function Area(r As Double) As Double'),
});
