import { lines, testSamples } from '../helpers';

testSamples('SQL', {
  '--': lines('-- ', 'CREATE FUNCTION area(r float) RETURNS float'),
});
