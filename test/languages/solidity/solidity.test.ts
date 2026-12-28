import { lines, testSamples } from '../helpers';

testSamples('Solidity', {
  '///': lines('/// ', 'function area(uint r) public pure returns (uint) {'),
});
