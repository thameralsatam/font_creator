import type { Dict } from './types';
import panels from './panels';
import screens from './screens';
import studio from './studio';
import utils from './utils';

// قاموس لكل مجموعة ملفات، يُدمج هنا
const all: Dict = Object.assign({}, studio, screens, panels, utils);
export default all;
