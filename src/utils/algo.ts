/**
 * 裸写 Coding 第 5 题（高频面试白板必考 2 道经典题，每题约 15–20 行！）：
 *   1. buildTree（扁平数组 O(n) 转树形结构 —— 后台菜单/组织架构/评论树必考！）
 *   2. isValidBrackets（栈校验有效括号 —— LeetCode 20 经典栈入门第一题！）
 *
 * 【题目 1：buildTree（要求时间复杂度 O(n)，绝不用双重 for 暴力递归 O(n²)！）】
 * 1. 导出类型 FlatNode：
 *    { id: string; parentId: string | null; name: string }
 * 2. 导出类型 TreeNode：
 *    FlatNode & { children: TreeNode[] }
 * 3. 导出函数：
 *    buildTree(items: readonly FlatNode[]): TreeNode[]
 *    - 完整示例：
 *      输入：
 *        [
 *          { id: '2', parentId: '1', name: '子部门A' },
 *          { id: '1', parentId: null, name: '总公司' },
 *          { id: '3', parentId: '2', name: '前端组' }
 *        ]
 *      输出（即使子节点排在父节点前面，也要正确挂到父节点的 children 下！）：
 *        [
 *          {
 *            id: '1', parentId: null, name: '总公司',
 *            children: [
 *              { id: '2', parentId: '1', name: '子部门A', children: [ { id: '3', parentId: '2', name: '前端组', children: [] } ] }
 *            ]
 *          }
 *        ]
 *    - 规则：
 *      - 不修改原输入 items 数组里的对象；
 *      - parentId === null 或在全列表中找不到对应父节点 id 的节点，视为根节点放入返回值 roots 中；
 *      - 同一层级兄弟节点保持它们在输入数组中的相对顺序。
 *
 * 【题目 2：isValidBrackets（栈匹配 '()' / '[]' / '{}'）】
 * 4. 导出函数：
 *    isValidBrackets(input: string): boolean
 *    - 完整示例：
 *      isValidBrackets('()[]{}')   -> true
 *      isValidBrackets('({[]})')   -> true
 *      isValidBrackets('(]')       -> false
 *      isValidBrackets('([)]')     -> false
 *      isValidBrackets('(((')      -> false
 *      isValidBrackets('')         -> true
 *    - 说明：只考虑字符串中的 6 种括号字符 '(', ')', '[', ']', '{', '}'（若出现其他非括号字符直接返回 false）。
 */

// TODO: 先收尾 src/index.ts 接线，然后发 2 句思路再亲手敲完这两题！



export  type FlatNode = {
     id :string ;
     parentId : string | null ;
     name : string ;
};

export type TreeNode = FlatNode & {
      children : TreeNode[]
}



export  function buildTree(items : readonly FlatNode[]) : TreeNode[] {
     const nodeMap = new Map<string, {id : string , parentId : string | null ,name:string , children : Array<Record<string,unknown>>}>() ;
     const roots : TreeNode[] = [] ;
     for(const item of items ){
         nodeMap.set(item.id,{...item,children:[]});
     }

     for(const item of items){
        const node = nodeMap.get(item.id) as TreeNode ;
        if(node.parentId !== null && nodeMap.has(node.parentId)){
            nodeMap.get(node.parentId)!.children.push(node);
        } else {
            roots.push(node) ;
        }
     }

     return roots ;
}

export function isValidBrackets(input : string ) : boolean {
       
       const  pairs : Record<string , string >= {'(': ')','[':']','{':'}'};
       const strs = ['(', ')', '[', ']', '{', '}'] ;
       const stack = [] ;

       for(const ch of input){
          if(!strs.includes(ch)){
            return false ;
          }

          if(ch in pairs){
             stack.push(pairs[ch]!);
          }else if(ch !==  stack.pop()){
             return false ;
          }
       }

       return  !stack.length;
       
} 