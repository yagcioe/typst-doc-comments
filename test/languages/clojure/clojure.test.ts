import { lines, testSamples } from '../helpers';

testSamples('Clojure', {
  ';;': lines(';; ', '(defn area [r]'),
});
