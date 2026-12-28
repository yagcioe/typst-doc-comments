import { lines, testSamples } from '../helpers';

testSamples('Fortran', {
  '!': lines('! ', 'function area(r)'),
  '!> (Doxygen)': lines('!> ', 'function area(r)'),
});
