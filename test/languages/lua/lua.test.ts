import { block, lines, testSamples } from '../helpers';

testSamples('Lua', {
  '--': lines('-- ', 'function area(r)'),
  '--- (LuaLS)': lines('--- ', 'local function area(r)'),
  '--[[': block('--[[', '  ', ']]', 'function area(r)'),
});
