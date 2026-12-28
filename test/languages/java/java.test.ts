import { block, testSamples } from '../helpers';

testSamples('Java', {
  '/** with annotations': block('/**', ' * ', ' */', ['@Override', '@SuppressWarnings({"unchecked", "rawtypes"})', 'public double area(double r) {']),
});
