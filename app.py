

from flask import Flask, render_template, request, jsonify
import subprocess
import re
from pycparser import c_parser, c_ast

app = Flask(__name__)

# =====================================
# EXPRESSION PARSER HELPERS & CODE GEN
# =====================================

def get_expr_text(node):
    if node is None:
        return ""
    if isinstance(node, c_ast.BinaryOp):
        left = get_expr_text(node.left)
        right = get_expr_text(node.right)
        return f"{left} {node.op} {right}"
    elif isinstance(node, c_ast.ID):
        return node.name
    elif isinstance(node, c_ast.Constant):
        return str(node.value)
    elif isinstance(node, c_ast.UnaryOp):
        expr = get_expr_text(node.expr)
        if node.op == 'p++':
            return f"{expr}++"
        elif node.op == 'p--':
            return f"{expr}--"
        else:
            return f"{node.op}{expr}"
    elif isinstance(node, c_ast.Assignment):
        left = get_expr_text(node.lvalue)
        right = get_expr_text(node.rvalue)
        return f"{left} {node.op} {right}"
    elif isinstance(node, c_ast.Decl):
        datatype = "int"
        try:
            datatype = " ".join(node.type.type.names)
        except:
            pass
        init_part = ""
        if node.init:
            init_part = f" = {get_expr_text(node.init)}"
        return f"{datatype} {node.name}{init_part}"
    elif isinstance(node, c_ast.Return):
        expr = get_expr_text(node.expr) if node.expr else ""
        return f"return {expr}".strip()
    return "expr"


# =====================================
# KEYWORDS
# =====================================

keywords = {
    "auto", "break", "case", "char", "const",
    "continue", "default", "do", "double",
    "else", "enum", "extern", "float", "for",
    "goto", "if", "int", "long", "register",
    "return", "short", "signed", "sizeof",
    "static", "struct", "switch", "typedef",
    "union", "unsigned", "void", "volatile",
    "while"
}

operators = {
    "+", "-", "*", "/", "%", "=",
    "==", "!=", ">", "<", ">=", "<=",
    "&&", "||", "!", "++", "--",
    "+=", "-=", "*=", "/="
}

symbols = {
    "(", ")", "{", "}", "[", "]",
    ";", ",", ".", "#", ":"
}

# =====================================
# AST CONVERTER
# =====================================

def ast_to_dict(node):

    if node is None:
        return None

    skip_nodes = (
        c_ast.TypeDecl,
        c_ast.IdentifierType,
        c_ast.FuncDecl
    )

    if isinstance(node, skip_nodes):

        children = []

        for _, child in node.children():

            child_node = ast_to_dict(child)

            if child_node:
                children.append(child_node)

        if len(children) == 1:
            return children[0]

        return {
            "name": "",
            "children": children
        }

    if isinstance(node, c_ast.FileAST):
        name = "Program"

    elif isinstance(node, c_ast.FuncDef):
        try:
            name = f"Function ({node.decl.name})"
        except:
            name = "Function"

    elif isinstance(node, c_ast.Decl):

        if node.name == "main":
            return None

        datatype = ""

        try:
            if isinstance(node.type, c_ast.TypeDecl):
                datatype = " ".join(node.type.type.names)
        except:
            pass

        try:
            name = f"Declaration ({datatype} {node.name})"
        except:
            name = "Declaration"

    elif isinstance(node, c_ast.Constant):
        name = f"Constant ({node.value})"

    elif isinstance(node, c_ast.ID):
        name = f"Identifier ({node.name})"

    elif isinstance(node, c_ast.BinaryOp):

        if node.op in ["<", ">", "<=", ">=", "==", "!="]:
            name = f"Condition ({node.op})"
        else:
            name = f"BinaryOp ({node.op})"

    elif isinstance(node, c_ast.Assignment):

        try:

            left = node.lvalue.name

            if isinstance(node.rvalue, c_ast.ID):
                right = node.rvalue.name

            elif isinstance(node.rvalue, c_ast.Constant):
                right = node.rvalue.value

            elif isinstance(node.rvalue, c_ast.BinaryOp):
                left_part = (
                    node.rvalue.left.name
                    if hasattr(node.rvalue.left, "name")
                    else ""
                )

                op = node.rvalue.op

                right_part = (
                    node.rvalue.right.value
                    if hasattr(node.rvalue.right, "value")
                    else ""
                )

                right = (
                    f"{left_part} {op} {right_part}"
                )

            else:
                right = "expr"

            name = f"Assignment ({left} = {right})"

        except:
            name = "Assignment"

    elif isinstance(node, c_ast.If):
        name = "If Statement"

    elif isinstance(node, c_ast.For):
        name = "For Loop"

    elif isinstance(node, c_ast.While):
        name = "While Loop"

    elif isinstance(node, c_ast.DoWhile):
        name = "Do-While Loop"

    elif isinstance(node, c_ast.Switch):
        name = "Switch Statement"

    elif isinstance(node, c_ast.Case):
        name = f"Case ({get_expr_text(node.expr)})"

    elif isinstance(node, c_ast.Default):
        name = "Default"

    elif isinstance(node, c_ast.Return):
        name = "Return Statement"

    elif isinstance(node, c_ast.FuncCall):

        try:
            name = f"Function Call ({node.name.name})"
        except:
            name = "Function Call"

    elif isinstance(node, c_ast.Compound):
        name = "Block"

    else:
        name = type(node).__name__

    result = {
        "name": name,
        "children": []
    }

    for _, child in node.children():

        child_node = ast_to_dict(child)

        if child_node:
            result["children"].append(child_node)

    return result


def generate_cfg(ast_root):

    nodes = []
    edges = []

    counter = 0

    def new_node(label):

        nonlocal counter

        counter += 1

        node_id = f"N{counter}"

        nodes.append((node_id, label))

        return node_id

    start = new_node("Start")

    previous = start

    def visit(node, prev):

        if node is None:
            return prev

        if isinstance(node, c_ast.Decl):

            if node.name != "main":
                text = get_expr_text(node)
                current = new_node(text)
                edges.append((prev, current))
                return current

        elif isinstance(node, c_ast.Assignment):
            text = get_expr_text(node)
            current = new_node(text)
            edges.append((prev, current))
            return current

        elif isinstance(node, c_ast.If):
            condition = get_expr_text(node.cond)
            cond_node = new_node(condition)
            edges.append((prev, cond_node))

            true_node = new_node("True")
            false_node = new_node("False")

            edges.append((cond_node, true_node))
            edges.append((cond_node, false_node))

            true_end = visit(node.iftrue, true_node)

            if node.iffalse:
                false_end = visit(node.iffalse, false_node)
            else:
                false_end = false_node

            merge_node = new_node("Merge")
            edges.append((true_end, merge_node))
            edges.append((false_end, merge_node))

            return merge_node

        elif isinstance(node, c_ast.While):
            condition = get_expr_text(node.cond)
            cond_node = new_node(condition)
            edges.append((prev, cond_node))

            true_node = new_node("True")
            false_node = new_node("False")

            edges.append((cond_node, true_node))
            edges.append((cond_node, false_node))

            body_end = visit(node.stmt, true_node)
            edges.append((body_end, cond_node))

            return false_node

        elif isinstance(node, c_ast.DoWhile):
            body_node = new_node("Do-While Body")
            edges.append((prev, body_node))

            body_end = visit(node.stmt, body_node)

            condition = get_expr_text(node.cond)
            cond_node = new_node(condition)
            edges.append((body_end, cond_node))

            true_node = new_node("True")
            false_node = new_node("False")

            edges.append((cond_node, true_node))
            edges.append((cond_node, false_node))
            edges.append((true_node, body_node))

            return false_node

        elif isinstance(node, c_ast.Switch):
            switch_expr = get_expr_text(node.cond)
            switch_node = new_node(f"Switch ({switch_expr})")
            edges.append((prev, switch_node))

            merge_node = new_node("Merge")

            items = []
            if isinstance(node.stmt, c_ast.Compound):
                items = node.stmt.block_items or []
            elif node.stmt:
                items = [node.stmt]

            for item in items:
                if isinstance(item, c_ast.Case):
                    case_val = get_expr_text(item.expr)
                    case_node = new_node(f"Case {case_val}")
                    edges.append((switch_node, case_node))

                    curr = case_node
                    for stmt in (item.stmts or []):
                        if isinstance(stmt, c_ast.Break):
                            edges.append((curr, merge_node))
                            curr = None
                            break
                        else:
                            curr = visit(stmt, curr)
                    if curr:
                        edges.append((curr, merge_node))

                elif isinstance(item, c_ast.Default):
                    default_node = new_node("Default")
                    edges.append((switch_node, default_node))

                    curr = default_node
                    for stmt in (item.stmts or []):
                        if isinstance(stmt, c_ast.Break):
                            edges.append((curr, merge_node))
                            curr = None
                            break
                        else:
                            curr = visit(stmt, curr)
                    if curr:
                        edges.append((curr, merge_node))

            return merge_node

        elif isinstance(node, c_ast.For):
            curr = prev
            if node.init:
                curr = visit(node.init, curr)

            condition = get_expr_text(node.cond) if node.cond else "True"
            cond_node = new_node(condition)
            edges.append((curr, cond_node))

            true_node = new_node("True")
            false_node = new_node("False")

            edges.append((cond_node, true_node))
            edges.append((cond_node, false_node))

            body_end = visit(node.stmt, true_node)
            if node.next:
                body_end = visit(node.next, body_end)

            edges.append((body_end, cond_node))

            return false_node

        elif isinstance(node, c_ast.Return):
            text = get_expr_text(node)
            current = new_node(text)
            edges.append((prev, current))
            return current

        for _, child in node.children():
            prev = visit(child, prev)

        return prev

    last = visit(ast_root, previous)

    end = new_node("End")

    edges.append(
        (last, end)
    )

    mermaid = "flowchart TD\n\n"

    for node_id, label in nodes:
        if "<" in label or ">" in label or "==" in label or "!=" in label:

            mermaid += (
                f'{node_id}{{"{label}"}}\n'
            )

        else:

            mermaid += (
                f'{node_id}["{label}"]\n'
            )

    mermaid += "\n"

    for src, dst in edges:

        mermaid += (
            f"{src} --> {dst}\n"
        )

    return mermaid
# =====================================

def generate_dfg(ast_root):
    """Generate a Data Flow Graph (DFG) from the AST.
    Returns a dict with 'nodes' and 'edges' lists.
    Each node: {"id": str, "label": str, "type": "variable"|"constant"|"operator"|"function"}
    Each edge: {"source": str, "target": str}
    """
    nodes = []
    edges = []
    node_counter = 0
    node_map = {}

    def add_node(kind, name):
        nonlocal node_counter
        key = (kind, name)
        if key in node_map:
            return node_map[key]
        node_id = f"N{node_counter}"
        node_counter += 1
        node_map[key] = node_id
        nodes.append({"id": node_id, "label": name, "type": kind})
        return node_id

    def process_expr(expr):
        if isinstance(expr, c_ast.BinaryOp):
            op_id = add_node("operator", expr.op)
            left_id = process_expr(expr.left)
            right_id = process_expr(expr.right)
            if left_id:
                edges.append({"source": left_id, "target": op_id})
            if right_id:
                edges.append({"source": right_id, "target": op_id})
            return op_id
        elif isinstance(expr, c_ast.ID):
            return add_node("variable", expr.name)
        elif isinstance(expr, c_ast.Constant):
            return add_node("constant", expr.value)
        elif isinstance(expr, c_ast.FuncCall):
            func_name = expr.name.name if isinstance(expr.name, c_ast.ID) else "func"
            func_id = add_node("function", func_name)
            if expr.args:
                for arg in expr.args.exprs:
                    arg_id = process_expr(arg)
                    if arg_id:
                        edges.append({"source": arg_id, "target": func_id})
            return func_id
        elif isinstance(expr, c_ast.UnaryOp):
            op_id = add_node("operator", expr.op)
            sub_id = process_expr(expr.expr)
            if sub_id:
                edges.append({"source": sub_id, "target": op_id})
            return op_id
        else:
            return None

    def visit(node):
        if isinstance(node, c_ast.Assignment):
            target_id = None
            if isinstance(node.lvalue, c_ast.ID):
                target_id = add_node("variable", node.lvalue.name)
            rhs_id = process_expr(node.rvalue)
            if rhs_id and target_id:
                edges.append({"source": rhs_id, "target": target_id})
        elif isinstance(node, c_ast.Decl):
            if node.init:
                var_id = add_node("variable", node.name)
                init_id = process_expr(node.init)
                if init_id:
                    edges.append({"source": init_id, "target": var_id})
        elif isinstance(node, c_ast.FuncCall):
            process_expr(node)
        else:
            for _, child in node.children():
                visit(child)

    if ast_root:
        visit(ast_root)
    return {"nodes": nodes, "edges": edges}


# =====================================
# CODE PROPERTY GRAPH (CPG)
# CPG = single AST node set + AST edges + CFG edges + DFG edges
# All three edge types are overlaid on the SAME node set.
# =====================================

def generate_cpg(ast_root):
    """
    Generate a true Code Property Graph where AST nodes are shared by all three
    graph layers:
      - AST edges  (blue)  : parent → child structural edges
      - CFG edges  (black) : sequential control-flow edges between statements
      - DFG edges  (red)   : data-dependency edges between expressions

    Node cpg_type determines colour:
      ast      → purple  (structural / compound / function nodes)
      cfg      → green   (statement nodes: Decl, Assignment, If, While, Return …)
      variable → yellow
      constant → orange
      operator → violet
      function → pink
    """
    cpg_nodes = []
    cpg_edges = []
    # Maps Python id(ast_node) → CPG node id string
    nmap = {}
    counter = [0]

    # Wrapper node types that should be skipped (pass-through to children)
    SKIP = (c_ast.TypeDecl, c_ast.IdentifierType, c_ast.FuncDecl,
            c_ast.ParamList, c_ast.DeclList)

    # Helper to add unique edges
    def add_edge(src, dst, etype):
        if not src or not dst:
            return
        edge = {"source": src, "target": dst, "edge_type": etype}
        if edge not in cpg_edges:
            cpg_edges.append(edge)

    def _new_cpg_id():
        counter[0] += 1
        return f"CPG_{counter[0]}"

    def _cpg_type(node):
        if isinstance(node, (c_ast.FileAST, c_ast.FuncDef, c_ast.Compound)):
            return "ast"
        elif isinstance(node, (c_ast.If, c_ast.For, c_ast.While,
                                c_ast.DoWhile, c_ast.Switch,
                                c_ast.Decl, c_ast.Assignment,
                                c_ast.Return, c_ast.FuncCall,
                                c_ast.Break, c_ast.Continue,
                                c_ast.Case, c_ast.Default)):
            return "cfg"
        elif isinstance(node, c_ast.ID):
            return "variable"
        elif isinstance(node, c_ast.Constant):
            return "constant"
        elif isinstance(node, (c_ast.BinaryOp, c_ast.UnaryOp)):
            return "operator"
        else:
            return "ast"

    def _label(node):
        if isinstance(node, c_ast.FileAST):
            return "Program"
        elif isinstance(node, c_ast.FuncDef):
            try:    return f"Function: {node.decl.name}"
            except: return "Function"
        elif isinstance(node, c_ast.Decl):
            try:    dt = " ".join(node.type.type.names)
            except: dt = ""
            init = f" = {get_expr_text(node.init)}" if node.init else ""
            return f"Decl\n{dt} {node.name}{init}".strip()
        elif isinstance(node, c_ast.Constant):
            return node.value
        elif isinstance(node, c_ast.ID):
            return node.name
        elif isinstance(node, c_ast.BinaryOp):
            return node.op
        elif isinstance(node, c_ast.UnaryOp):
            return node.op
        elif isinstance(node, c_ast.Assignment):
            try:    lhs = get_expr_text(node.lvalue)
            except: lhs = "?"
            return f"Assign\n{lhs} {node.op} {get_expr_text(node.rvalue)}"
        elif isinstance(node, c_ast.If):
            return f"If\n({get_expr_text(node.cond)})"
        elif isinstance(node, c_ast.For):
            return "For Loop"
        elif isinstance(node, c_ast.While):
            return f"While\n({get_expr_text(node.cond)})"
        elif isinstance(node, c_ast.DoWhile):
            return "Do-While"
        elif isinstance(node, c_ast.Switch):
            return f"Switch\n({get_expr_text(node.cond)})"
        elif isinstance(node, c_ast.Return):
            expr = get_expr_text(node.expr) if node.expr else ""
            return f"Return {expr}".strip()
        elif isinstance(node, c_ast.FuncCall):
            try:    return f"Call\n{node.name.name}"
            except: return "FuncCall"
        elif isinstance(node, c_ast.Compound):
            return "Block"
        elif isinstance(node, c_ast.Break):
            return "break"
        elif isinstance(node, c_ast.Continue):
            return "continue"
        elif isinstance(node, c_ast.Case):
            return f"case {get_expr_text(node.expr)}"
        elif isinstance(node, c_ast.Default):
            return "default"
        else:
            return type(node).__name__

    # Phase 1: Walk AST and create nodes and structural edges
    def walk_ast(node, parent_id=None):
        if node is None:
            return None
        if isinstance(node, SKIP):
            for _, child in node.children():
                walk_ast(child, parent_id)
            return None

        nid = _new_cpg_id()
        nmap[id(node)] = nid
        cpg_nodes.append({
            "id":       nid,
            "label":    _label(node),
            "cpg_type": _cpg_type(node)
        })
        if parent_id is not None:
            add_edge(parent_id, nid, "ast")
        for _, child in node.children():
            walk_ast(child, nid)
        return nid

    if ast_root:
        walk_ast(ast_root)

    # Phase 2: Compute CFG Entry and Exits to build Control Flow Graph edges
    def get_cfg_entry(node):
        if node is None:
            return None
        if isinstance(node, (c_ast.Decl, c_ast.Assignment, c_ast.Return, c_ast.FuncCall,
                                c_ast.If, c_ast.While, c_ast.DoWhile, c_ast.For,
                                c_ast.Switch, c_ast.Break, c_ast.Continue, c_ast.Case, c_ast.Default)):
            return nmap.get(id(node))
        if isinstance(node, c_ast.Compound):
            for item in (node.block_items or []):
                entry = get_cfg_entry(item)
                if entry:
                    return entry
            return None
        if isinstance(node, c_ast.FuncDef):
            return get_cfg_entry(node.body)
        if isinstance(node, c_ast.FileAST):
            for _, child in node.children():
                entry = get_cfg_entry(child)
                if entry:
                    return entry
            return None
        for _, child in node.children():
            entry = get_cfg_entry(child)
            if entry:
                return entry
        return None

    def get_cfg_exits(node):
        if node is None:
            return []
        if isinstance(node, (c_ast.Return, c_ast.Break, c_ast.Continue)):
            return []
        if isinstance(node, (c_ast.Decl, c_ast.Assignment, c_ast.FuncCall)):
            nid = nmap.get(id(node))
            return [nid] if nid else []
        if isinstance(node, c_ast.Compound):
            items = node.block_items or []
            for item in reversed(items):
                exits = get_cfg_exits(item)
                if exits:
                    return exits
            return []
        if isinstance(node, c_ast.If):
            exits = []
            if node.iftrue:
                exits.extend(get_cfg_exits(node.iftrue))
            if node.iffalse:
                exits.extend(get_cfg_exits(node.iffalse))
            else:
                nid = nmap.get(id(node))
                if nid:
                    exits.append(nid)
            return exits
        if isinstance(node, (c_ast.While, c_ast.For, c_ast.DoWhile)):
            nid = nmap.get(id(node))
            return [nid] if nid else []
        if isinstance(node, c_ast.FuncDef):
            return get_cfg_exits(node.body)
        exits = []
        for _, child in node.children():
            exits.extend(get_cfg_exits(child))
        return exits

    def walk_cfg(node):
        if node is None:
            return
        if isinstance(node, c_ast.FileAST):
            for _, child in node.children():
                walk_cfg(child)
        elif isinstance(node, c_ast.FuncDef):
            walk_cfg(node.body)
        elif isinstance(node, c_ast.Compound):
            items = node.block_items or []
            prev_exits = []
            for item in items:
                walk_cfg(item)
                entry = get_cfg_entry(item)
                if entry:
                    for ext in prev_exits:
                        add_edge(ext, entry, "cfg")
                    prev_exits = get_cfg_exits(item)
        elif isinstance(node, c_ast.If):
            nid = nmap.get(id(node))
            walk_cfg(node.iftrue)
            walk_cfg(node.iffalse)
            if nid:
                if node.iftrue:
                    entry = get_cfg_entry(node.iftrue)
                    if entry:
                        add_edge(nid, entry, "cfg")
                if node.iffalse:
                    entry = get_cfg_entry(node.iffalse)
                    if entry:
                        add_edge(nid, entry, "cfg")
        elif isinstance(node, c_ast.While):
            nid = nmap.get(id(node))
            walk_cfg(node.stmt)
            if nid and node.stmt:
                entry = get_cfg_entry(node.stmt)
                if entry:
                    add_edge(nid, entry, "cfg")
                exits = get_cfg_exits(node.stmt)
                for ext in exits:
                    add_edge(ext, nid, "cfg")
        elif isinstance(node, c_ast.DoWhile):
            nid = nmap.get(id(node))
            walk_cfg(node.stmt)
            if nid and node.stmt:
                exits = get_cfg_exits(node.stmt)
                for ext in exits:
                    add_edge(ext, nid, "cfg")
                entry = get_cfg_entry(node.stmt)
                if entry:
                    add_edge(nid, entry, "cfg")
        elif isinstance(node, c_ast.For):
            nid = nmap.get(id(node))
            walk_cfg(node.init)
            walk_cfg(node.stmt)
            walk_cfg(node.next)
            if node.init and nid:
                exits = get_cfg_exits(node.init)
                for ext in exits:
                    add_edge(ext, nid, "cfg")
            if nid and node.stmt:
                entry = get_cfg_entry(node.stmt)
                if entry:
                    add_edge(nid, entry, "cfg")
            if node.stmt and node.next:
                exits = get_cfg_exits(node.stmt)
                entry = get_cfg_entry(node.next)
                if entry:
                    for ext in exits:
                        add_edge(ext, entry, "cfg")
            if node.next and nid:
                exits = get_cfg_exits(node.next)
                for ext in exits:
                    add_edge(ext, nid, "cfg")

    if ast_root:
        walk_cfg(ast_root)

    # Phase 3: Walk expressions and build DFG edges based on reaching definitions
    def analyze_dataflow(node, defs):
        if node is None:
            return defs

        if isinstance(node, c_ast.Decl):
            nid = nmap.get(id(node))
            if node.name:
                if node.init:
                    defs = analyze_dataflow(node.init, defs)
                    init_id = nmap.get(id(node.init))
                    if nid and init_id:
                        add_edge(init_id, nid, "dfg")
                if nid:
                    defs = dict(defs)
                    defs[node.name] = {nid}
            return defs

        elif isinstance(node, c_ast.Assignment):
            nid = nmap.get(id(node))
            defs = analyze_dataflow(node.rvalue, defs)
            if isinstance(node.lvalue, c_ast.ID):
                lhs_id = nmap.get(id(node.lvalue))
                rhs_id = nmap.get(id(node.rvalue))
                if lhs_id and rhs_id:
                    add_edge(rhs_id, lhs_id, "dfg")
                if lhs_id:
                    defs = dict(defs)
                    defs[node.lvalue.name] = {lhs_id}
            else:
                defs = analyze_dataflow(node.lvalue, defs)
            return defs

        elif isinstance(node, c_ast.ID):
            nid = nmap.get(id(node))
            if nid and node.name in defs:
                for def_id in defs[node.name]:
                    add_edge(def_id, nid, "dfg")
            return defs

        elif isinstance(node, c_ast.BinaryOp):
            nid = nmap.get(id(node))
            defs = analyze_dataflow(node.left, defs)
            defs = analyze_dataflow(node.right, defs)
            left_id = nmap.get(id(node.left))
            right_id = nmap.get(id(node.right))
            if nid and left_id:
                add_edge(left_id, nid, "dfg")
            if nid and right_id:
                add_edge(right_id, nid, "dfg")
            return defs

        elif isinstance(node, c_ast.UnaryOp):
            nid = nmap.get(id(node))
            if node.op in ['++', '--', 'p++', 'p--']:
                if isinstance(node.expr, c_ast.ID):
                    expr_id = nmap.get(id(node.expr))
                    if expr_id and node.expr.name in defs:
                        for def_id in defs[node.expr.name]:
                            add_edge(def_id, expr_id, "dfg")
                    if nid and expr_id:
                        add_edge(expr_id, nid, "dfg")
                    if nid:
                        defs = dict(defs)
                        defs[node.expr.name] = {nid}
                else:
                    defs = analyze_dataflow(node.expr, defs)
            else:
                defs = analyze_dataflow(node.expr, defs)
                expr_id = nmap.get(id(node.expr))
                if nid and expr_id:
                    add_edge(expr_id, nid, "dfg")
            return defs

        elif isinstance(node, c_ast.If):
            defs = analyze_dataflow(node.cond, defs)
            nid = nmap.get(id(node))
            cond_id = nmap.get(id(node.cond))
            if nid and cond_id:
                add_edge(cond_id, nid, "dfg")
            defs_in = dict(defs)
            defs_then = analyze_dataflow(node.iftrue, dict(defs_in))
            if node.iffalse:
                defs_else = analyze_dataflow(node.iffalse, dict(defs_in))
            else:
                defs_else = defs_in
            merged_defs = dict(defs_in)
            all_vars = set(defs_then.keys()) | set(defs_else.keys())
            for var in all_vars:
                set_then = defs_then.get(var, set())
                set_else = defs_else.get(var, set())
                merged_defs[var] = set_then | set_else
            return merged_defs

        elif isinstance(node, (c_ast.While, c_ast.DoWhile, c_ast.For)):
            defs_in = dict(defs)
            if isinstance(node, c_ast.For):
                defs = analyze_dataflow(node.init, defs)
                if node.cond:
                    defs = analyze_dataflow(node.cond, defs)
                    nid = nmap.get(id(node))
                    cond_id = nmap.get(id(node.cond))
                    if nid and cond_id:
                        add_edge(cond_id, nid, "dfg")
                defs = analyze_dataflow(node.stmt, defs)
                defs = analyze_dataflow(node.next, defs)
            else:
                if node.cond:
                    defs = analyze_dataflow(node.cond, defs)
                    nid = nmap.get(id(node))
                    cond_id = nmap.get(id(node.cond))
                    if nid and cond_id:
                        add_edge(cond_id, nid, "dfg")
                defs = analyze_dataflow(node.stmt, defs)
            merged_defs = {}
            all_vars = set(defs_in.keys()) | set(defs.keys())
            for var in all_vars:
                merged_defs[var] = defs_in.get(var, set()) | defs.get(var, set())
            if isinstance(node, c_ast.For):
                if node.cond:
                    analyze_dataflow(node.cond, merged_defs)
                analyze_dataflow(node.stmt, merged_defs)
                analyze_dataflow(node.next, merged_defs)
            else:
                if node.cond:
                    analyze_dataflow(node.cond, merged_defs)
                analyze_dataflow(node.stmt, merged_defs)
            return merged_defs

        elif isinstance(node, c_ast.FuncCall):
            nid = nmap.get(id(node))
            defs = analyze_dataflow(node.name, defs)
            if node.args:
                for arg in (node.args.exprs or []):
                    defs = analyze_dataflow(arg, defs)
                    arg_id = nmap.get(id(arg))
                    if nid and arg_id:
                        add_edge(arg_id, nid, "dfg")
            return defs

        for _, child in node.children():
            defs = analyze_dataflow(child, defs)
        return defs

    if ast_root:
        analyze_dataflow(ast_root, {})

    return {"nodes": cpg_nodes, "edges": cpg_edges}

# ========= FEATURE ANALYSIS & GENERATION MODULES =========
# FEATURE ANALYSIS & GENERATION MODULES
# =====================================



def calculate_complexity(node):
    if node is None:
        return 0
    count = 0
    if isinstance(node, (c_ast.If, c_ast.For, c_ast.While, c_ast.DoWhile, c_ast.Case)):
        count = 1
    for _, child in node.children():
        count += calculate_complexity(child)
    return count


def generate_tac(ast_root):
    tac_instructions = []
    temp_counter = 0
    label_counter = 0

    def new_temp():
        nonlocal temp_counter
        temp_counter += 1
        return f"t{temp_counter}"

    def new_label():
        nonlocal label_counter
        label_counter += 1
        return f"L{label_counter}"

    def emit(instr):
        tac_instructions.append(instr)

    def emit_label(label):
        tac_instructions.append(f"{label}:")

    def expr(node):
        """Evaluate an expression node; return the variable/temp holding its value."""
        if node is None:
            return ""

        if isinstance(node, c_ast.Constant):
            return str(node.value)

        elif isinstance(node, c_ast.ID):
            return str(node.name)

        elif isinstance(node, c_ast.BinaryOp):
            left_val = expr(node.left)
            right_val = expr(node.right)
            temp = new_temp()
            emit(f"{temp} = {left_val} {node.op} {right_val}")
            return temp

        elif isinstance(node, c_ast.UnaryOp):
            expr_val = expr(node.expr)
            temp = new_temp()
            if node.op == 'p++':
                emit(f"{temp} = {expr_val} + 1")
                emit(f"{expr_val} = {temp}")
                return expr_val
            elif node.op == 'p--':
                emit(f"{temp} = {expr_val} - 1")
                emit(f"{expr_val} = {temp}")
                return expr_val
            else:
                emit(f"{temp} = {node.op}{expr_val}")
                return temp

        elif isinstance(node, c_ast.Assignment):
            right_val = expr(node.rvalue)
            left_val = expr(node.lvalue)
            emit(f"{left_val} = {right_val}")
            return left_val

        elif isinstance(node, c_ast.FuncCall):
            # Evaluate arguments first
            arg_temps = []
            if node.args:
                for arg in (node.args.exprs or []):
                    arg_val = expr(arg)
                    arg_temps.append(arg_val)
                    emit(f"param {arg_val}")
            func_name = node.name.name if isinstance(node.name, c_ast.ID) else "func"
            temp = new_temp()
            n_args = len(arg_temps)
            emit(f"{temp} = call {func_name}, {n_args}")
            return temp

        return ""

    def stmt(node):
        """Generate TAC for a statement node (no return value needed)."""
        if node is None:
            return

        if isinstance(node, c_ast.Constant):
            expr(node)

        elif isinstance(node, c_ast.ID):
            pass  # bare identifier — no-op in statement position

        elif isinstance(node, (c_ast.Assignment, c_ast.UnaryOp, c_ast.BinaryOp)):
            expr(node)

        elif isinstance(node, c_ast.FuncCall):
            expr(node)

        elif isinstance(node, c_ast.Decl):
            if node.init:
                init_val = expr(node.init)
                emit(f"{node.name} = {init_val}")

        elif isinstance(node, c_ast.Return):
            if node.expr:
                ret_val = expr(node.expr)
                emit(f"return {ret_val}")
            else:
                emit("return")

        elif isinstance(node, c_ast.If):
            cond_val = expr(node.cond)
            false_label = new_label()
            end_label = new_label()

            if node.iffalse:
                emit(f"if_false {cond_val} goto {false_label}")
                stmt(node.iftrue)
                emit(f"goto {end_label}")
                emit_label(false_label)
                stmt(node.iffalse)
                emit_label(end_label)
            else:
                emit(f"if_false {cond_val} goto {false_label}")
                stmt(node.iftrue)
                emit_label(false_label)

        elif isinstance(node, c_ast.While):
            start_label = new_label()
            end_label = new_label()
            emit_label(start_label)
            cond_val = expr(node.cond)
            emit(f"if_false {cond_val} goto {end_label}")
            stmt(node.stmt)
            emit(f"goto {start_label}")
            emit_label(end_label)

        elif isinstance(node, c_ast.DoWhile):
            start_label = new_label()
            emit_label(start_label)
            stmt(node.stmt)
            cond_val = expr(node.cond)
            emit(f"if_true {cond_val} goto {start_label}")

        elif isinstance(node, c_ast.For):
            start_label = new_label()
            end_label = new_label()
            # Init
            if node.init:
                stmt(node.init)
            emit_label(start_label)
            # Condition
            if node.cond:
                cond_val = expr(node.cond)
                emit(f"if_false {cond_val} goto {end_label}")
            # Body
            stmt(node.stmt)
            # Increment
            if node.next:
                expr(node.next)
            emit(f"goto {start_label}")
            emit_label(end_label)

        elif isinstance(node, c_ast.Switch):
            switch_val = expr(node.cond)
            end_label = new_label()
            # Collect cases
            items = []
            if isinstance(node.stmt, c_ast.Compound):
                items = node.stmt.block_items or []
            elif node.stmt:
                items = [node.stmt]

            case_labels = []
            default_label = None

            # First pass: generate labels
            for item in items:
                if isinstance(item, c_ast.Case):
                    lbl = new_label()
                    case_labels.append((item, lbl))
                elif isinstance(item, c_ast.Default):
                    default_label = (item, new_label())

            # Emit jump table
            for item, lbl in case_labels:
                case_val = expr(item.expr)
                temp = new_temp()
                emit(f"{temp} = {switch_val} == {case_val}")
                emit(f"if_true {temp} goto {lbl}")
            if default_label:
                emit(f"goto {default_label[1]}")
            else:
                emit(f"goto {end_label}")

            # Emit case bodies
            for item, lbl in case_labels:
                emit_label(lbl)
                for s in (item.stmts or []):
                    if isinstance(s, c_ast.Break):
                        emit(f"goto {end_label}")
                        break
                    else:
                        stmt(s)

            if default_label:
                emit_label(default_label[1])
                for s in (default_label[0].stmts or []):
                    if isinstance(s, c_ast.Break):
                        emit(f"goto {end_label}")
                        break
                    else:
                        stmt(s)

            emit_label(end_label)

        elif isinstance(node, c_ast.Break):
            emit("break")

        elif isinstance(node, c_ast.Continue):
            emit("continue")

        elif isinstance(node, c_ast.Compound):
            for item in (node.block_items or []):
                stmt(item)

        elif isinstance(node, c_ast.FuncDef):
            func_name = node.decl.name if node.decl else "func"
            emit(f"func_begin {func_name}")
            stmt(node.body)
            emit(f"func_end {func_name}")

        elif isinstance(node, c_ast.FileAST):
            for _, child in node.children():
                stmt(child)

        else:
            # Generic fallthrough for wrapper nodes
            for _, child in node.children():
                stmt(child)

    stmt(ast_root)
    return tac_instructions


def optimize_dag(tac_instructions):
    optimized = []
    expr_to_temp = {}
    aliases = {}
    
    binary_op_pattern = re.compile(r"^(\w+)\s*=\s*(\w+)\s*([\+\-\*/%&\|\^<>!=]=?|&&|\|\|)\s*(\w+)$")
    plain_assign_pattern = re.compile(r"^(\w+)\s*=\s*(.+)$")
    
    for instr in tac_instructions:
        instr = instr.strip()
        
        bin_match = binary_op_pattern.match(instr)
        if bin_match:
            dest, arg1, op, arg2 = bin_match.groups()
            
            arg1_val = aliases.get(arg1, arg1)
            arg2_val = aliases.get(arg2, arg2)
            
            expr_key = f"{arg1_val} {op} {arg2_val}"
            
            if expr_key in expr_to_temp:
                existing_temp = expr_to_temp[expr_key]
                aliases[dest] = existing_temp
                if not dest.startswith('t'):
                    optimized.append(f"{dest} = {existing_temp}")
            else:
                expr_to_temp[expr_key] = dest
                keys_to_remove = [k for k in expr_to_temp if dest in k.split()]
                for k in keys_to_remove:
                    del expr_to_temp[k]
                    
                optimized.append(f"{dest} = {arg1_val} {op} {arg2_val}")
                if dest in aliases:
                    del aliases[dest]
            continue
            
        plain_match = plain_assign_pattern.match(instr)
        if plain_match:
            dest, src = plain_match.groups()
            src = src.strip()
            
            src_val = aliases.get(src, src)
            
            keys_to_remove = [k for k in expr_to_temp if dest in k.split()]
            for k in keys_to_remove:
                del expr_to_temp[k]
                
            if dest == src_val:
                continue
                
            optimized.append(f"{dest} = {src_val}")
            
            if re.match(r"^\w+$", src_val):
                aliases[dest] = src_val
            else:
                if dest in aliases:
                    del aliases[dest]
            continue
            
        optimized.append(instr)
        
    return optimized


def generate_quadruples(tac_instructions):
    quads = []
    binary_op_pattern = re.compile(r"^(\w+)\s*=\s*([a-zA-Z0-9_]+)\s*([\+\-\*/%&\|\^<>!=]=?|&&|\|\|)\s*([a-zA-Z0-9_]+)$")
    unary_op_pattern = re.compile(r"^(\w+)\s*=\s*([\+\-\*!~])\s*([a-zA-Z0-9_]+)$")
    call_pattern = re.compile(r"^(\w+)\s*=\s*call\s+(\w+),\s*(\d+)$")
    param_pattern = re.compile(r"^param\s+(.+)$")
    return_pattern = re.compile(r"^return(?:\s+(.+))?$")
    label_pattern = re.compile(r"^(L\d+):$")
    if_false_pattern = re.compile(r"^if_false\s+(\w+)\s+goto\s+(L\d+)$")
    if_true_pattern = re.compile(r"^if_true\s+(\w+)\s+goto\s+(L\d+)$")
    goto_pattern = re.compile(r"^goto\s+(L\d+)$")
    func_begin_pattern = re.compile(r"^func_begin\s+(\w+)$")
    func_end_pattern = re.compile(r"^func_end\s+(\w+)$")
    plain_assign_pattern = re.compile(r"^(\w+)\s*=\s*(.+)$")

    for instr in tac_instructions:
        instr = instr.strip()

        # Label
        m = label_pattern.match(instr)
        if m:
            quads.append({"op": "label", "arg1": m.group(1), "arg2": "-", "result": "-"})
            continue

        # if_false
        m = if_false_pattern.match(instr)
        if m:
            quads.append({"op": "if_false", "arg1": m.group(1), "arg2": "-", "result": m.group(2)})
            continue

        # if_true
        m = if_true_pattern.match(instr)
        if m:
            quads.append({"op": "if_true", "arg1": m.group(1), "arg2": "-", "result": m.group(2)})
            continue

        # goto
        m = goto_pattern.match(instr)
        if m:
            quads.append({"op": "goto", "arg1": "-", "arg2": "-", "result": m.group(1)})
            continue

        # param
        m = param_pattern.match(instr)
        if m:
            quads.append({"op": "param", "arg1": m.group(1), "arg2": "-", "result": "-"})
            continue

        # call  t = call func, n
        m = call_pattern.match(instr)
        if m:
            quads.append({"op": "call", "arg1": m.group(2), "arg2": m.group(3), "result": m.group(1)})
            continue

        # return
        m = return_pattern.match(instr)
        if m:
            quads.append({"op": "return", "arg1": m.group(1) or "-", "arg2": "-", "result": "-"})
            continue

        # func_begin / func_end
        m = func_begin_pattern.match(instr)
        if m:
            quads.append({"op": "func_begin", "arg1": m.group(1), "arg2": "-", "result": "-"})
            continue
        m = func_end_pattern.match(instr)
        if m:
            quads.append({"op": "func_end", "arg1": m.group(1), "arg2": "-", "result": "-"})
            continue

        # Binary op  t = a OP b
        m = binary_op_pattern.match(instr)
        if m:
            dest, arg1, op, arg2 = m.groups()
            quads.append({"op": op, "arg1": arg1, "arg2": arg2, "result": dest})
            continue

        # Unary op  t = OP a
        m = unary_op_pattern.match(instr)
        if m:
            dest, op, arg = m.groups()
            quads.append({"op": op, "arg1": arg, "arg2": "-", "result": dest})
            continue

        # Plain assign  dest = src
        m = plain_assign_pattern.match(instr)
        if m:
            dest, src = m.groups()
            quads.append({"op": "=", "arg1": src.strip(), "arg2": "-", "result": dest})
            continue

    return quads

# =====================================
# HOME
# =====================================

@app.route("/")
def home():
    return render_template("index.html")


# =====================================
# ANALYZE
# =====================================

@app.route("/analyze", methods=["POST"])
def analyze():

    code = request.json.get("code", "")

    # =================================
    # SAVE FILE
    # =================================

    with open("temp.c", "w", encoding="utf-8") as f:
        f.write(code)

    # =================================
    # SYNTAX CHECK
    # =================================

    try:

        result = subprocess.run(
            ["gcc", "-fsyntax-only", "temp.c"],
            capture_output=True,
            text=True
        )

        if result.returncode == 0:
            syntax_result = "✅ Syntax Correct"

        else:
            syntax_result = result.stderr

    except Exception as e:

        syntax_result = str(e)

    # =================================
    # TOKEN ANALYSIS
    # =================================

    token_pattern = (
        r'\+\+|--|>=|<=|==|!=|\+=|-=|\*=|/=|&&|\|\|'
        r'|[A-Za-z_]\w*'
        r'|\d+\.\d+'
        r'|\d+'
        r'|[{}()\[\];,.:#=+\-*/%<>!]'
    )

    tokens = []

    for line_no, line in enumerate(code.split("\n"), start=1):

        line = line.strip()

        if line.startswith("#include"):

            tokens.append({
                "line": line_no,
                "lexeme": "#include",
                "token_type": "#include",
                "category": "Preprocessor"
            })

            header_match = re.search(r'<[^>]+>', line)

            if header_match:

                tokens.append({
                    "line": line_no,
                    "lexeme": header_match.group(),
                    "token_type": "Header File",
                    "category": "Header"
                })

            continue

        found_tokens = re.findall(
            token_pattern,
            line
        )

        for token in found_tokens:

            if token in keywords:
                category = "Keyword"

            elif token in operators:
                category = "Operator"

            elif token in symbols:
                category = "Delimiter"

            elif re.fullmatch(
                r'\d+(\.\d+)?',
                token
            ):
                category = "Constant"

            else:
                category = "Identifier"

            tokens.append({
                "line": line_no,
                "lexeme": token,
                "token_type": token,
                "category": category
            })

    # =================================
    # SYMBOL TABLE
    # =================================

    symbol_table = []

    declaration_pattern = (
        r'\b(int|float|char|double|long|short)\s+([A-Za-z_]\w*)'
    )

    for line_no, line in enumerate(code.split("\n"), start=1):

        matches = re.findall(
            declaration_pattern,
            line
        )

        for datatype, identifier in matches:

            symbol_table.append({

                "identifier": identifier,
                "datatype": datatype,
                "line": line_no

            })

    # =================================
    # AST
    # =================================

    ast_data = None
    cfg_data = ""
    tree = None
    try:

        parser = c_parser.CParser()

        cleaned_code = "\n".join(

            line

            for line in code.splitlines()

            if not line.strip().startswith("#include")

        )

        tree = parser.parse(cleaned_code)

        ast_data = ast_to_dict(tree)
        
        cfg_data = generate_cfg(tree)

    except Exception as e:

        print("CFG ERROR:", e)

        ast_data = {
            "name": "AST Error",
            "children": [
                {
                    "name": str(e)
                }
            ]
        }

        cfg_data = ""

    complexity_val = calculate_complexity(tree) + 1 if tree else 1
    tac_val = generate_tac(tree) if tree else []
    optimized_tac_val = optimize_dag(tac_val)
    quads_val = generate_quadruples(tac_val)
    dfg_val = generate_dfg(tree) if tree else {"nodes": [], "edges": []}
    cpg_val = generate_cpg(tree) if tree else {"nodes": [], "edges": []}

    return jsonify({

        "syntax": syntax_result,

        "tokens": tokens,

        "symbols": symbol_table,

        "ast": ast_data,

        "cfg": cfg_data,

        "dfg": dfg_val,

        "complexity": complexity_val,

        "tac": tac_val,

        "optimized_tac": optimized_tac_val,

        "quadruples": quads_val,

        "cpg": cpg_val
    })


import os

if __name__ == "__main__":
    port = int(os.environ.get("PORT", 5000))
    app.run(host="0.0.0.0", port=port, debug=False)
