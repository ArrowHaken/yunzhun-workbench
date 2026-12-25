// Stable IDs already used by the two fictional sellers in the hosted demo.
export const sellers=[{id:'sales-test',name:'许嘉宁'},{id:'sales-other',name:'周明远'}];
export const labStaff=['顾晴','唐子涵'];
export const partners=['禾川科技','云岚数据','海桐科技'];

// The two older accounting fixtures use different IDs for the same fictional contacts.
const roster = [
  ['chen',4,1,'陈晓雯','南川大学医学院','余敏',0,'呼吸医学课题组'],
  ['lin',1,2,'林知远','海棠医学中心','程星',0,'肾病研究组'],
  ['zhou',3,3,'周景然','岭江大学生命学院','黄茜',0,'发育生物学课题组'],
  ['lin2',2,4,'林书妍','南澜研究院','邓宁',1,'细胞研究组'],
  ['wang',5,5,'王海峰','岭江大学生命学院','刘畅',1,'细胞资源中心'],
  ['wu',6,6,'吴静','云溪医学院','叶佳',0,'基础医学课题组'],
  ['ye',7,7,'叶文博','东屿大学附属医院','沈妍',1,'临床研究中心'],
  ['fang',8,8,'方雅琴','锦川大学医学院','彭悦',1,'转化医学研究组'],
  ['yang',9,9,'杨蕾','海棠医学中心','于航',1,'病理研究组'],
  ['xu',10,10,'许博涵','南澜研究院','章禾',0,'免疫学课题组'],
  ['lu',11,11,'陆建平','江湾大学附属医院','程雨欣',1,'胸外科研究组'],
  ['luo',12,12,'罗嘉敏','江湾大学医学院','陈琪',0,'血液学课题组']
];
export function demoCustomers(local=false){
  return roster.map(([key,hostId,localId,name,company,agent,owner,groupName])=>({
    key,id:'C'+String(local?localId:hostId).padStart(2,'0'),name,company,agent,owner,groupName
  }));
}
