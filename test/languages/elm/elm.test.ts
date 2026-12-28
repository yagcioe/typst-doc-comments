import { block, testSamples } from '../helpers';

testSamples('Elm', {
  '{-|': block('{-|', '', '-}', 'area : Float -> Float'),
});
