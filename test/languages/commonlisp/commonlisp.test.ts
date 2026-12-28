import { lines, testSamples } from '../helpers';

testSamples('Common Lisp', {
  ';;;': lines(';;; ', '(defun area (r)'),
});
