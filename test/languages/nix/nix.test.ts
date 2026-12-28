import { lines, testSamples } from '../helpers';

testSamples('Nix', {
  '#': lines('# ', 'area = r: 3.14 * r * r;'),
});
