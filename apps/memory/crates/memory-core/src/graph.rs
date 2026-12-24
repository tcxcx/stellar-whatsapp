#![forbid(unsafe_code)]

use crate::scope::{ScopeError, ScopeKey, SourceId, ViewerPrincipal, VisibilityTier};
use serde::{Deserialize, Serialize};
use std::cmp::Ordering;
use std::collections::{BTreeMap, BTreeSet, BinaryHeap, VecDeque};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct GraphNode {
    pub id: String,
    pub scope: ScopeKey,
    pub entity_type: String,
    pub canonical_name: String,
    #[serde(default)]
    pub visibility: VisibilityTier,
    #[serde(default)]
    pub source_id: Option<SourceId>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct GraphEdge {
    pub id: String,
    pub scope: ScopeKey,
    pub from_id: String,
    pub to_id: String,
    pub relation: String,
    #[serde(default = "default_weight")]
    pub weight: f32,
    #[serde(default = "default_confidence")]
    pub confidence: f32,
    #[serde(default)]
    pub visibility: VisibilityTier,
    #[serde(default)]
    pub source_id: Option<SourceId>,
}

fn default_weight() -> f32 {
    1.0
}

fn default_confidence() -> f32 {
    1.0
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TraversalMode {
    Strongest,
    Fewest,
}

impl Default for TraversalMode {
    fn default() -> Self {
        Self::Strongest
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct NeighborhoodEdge {
    pub from_id: String,
    pub to_id: String,
    pub relation: String,
    pub weight: f32,
    pub confidence: f32,
    pub hop: u8,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct NeighborhoodResult {
    pub start_node: String,
    pub max_hops: u8,
    pub nodes: Vec<String>,
    pub edges: Vec<NeighborhoodEdge>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct WarmPathStep {
    pub from_id: String,
    pub to_id: String,
    pub relation: String,
    pub weight: f32,
    pub confidence: f32,
    pub step_cost: f32,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct WarmPath {
    pub mode: TraversalMode,
    pub nodes: Vec<String>,
    pub steps: Vec<WarmPathStep>,
    pub total_cost: f32,
    pub combined_strength: f32,
    pub hops: usize,
}

/// Compressed Sparse Row (CSR) representation of a scoped knowledge graph.
#[derive(Debug, Clone)]
pub struct CompressedSparseRowGraph {
    pub scope: ScopeKey,
    pub node_ids: Vec<String>,
    pub node_visibility: Vec<VisibilityTier>,
    pub row_offsets: Vec<usize>,
    pub column_targets: Vec<usize>,
    pub edge_weights: Vec<f32>,
    pub edge_confidences: Vec<f32>,
    pub edge_relations: Vec<String>,
    pub edge_visibility: Vec<VisibilityTier>,
    node_index: BTreeMap<String, usize>,
}

#[derive(Debug, Clone, Copy)]
struct DijkstraState {
    cost: f32,
    hops: usize,
    node: usize,
}

impl PartialEq for DijkstraState {
    fn eq(&self, other: &Self) -> bool {
        self.node == other.node
            && self.hops == other.hops
            && self.cost.to_bits() == other.cost.to_bits()
    }
}

impl Eq for DijkstraState {}

impl Ord for DijkstraState {
    fn cmp(&self, other: &Self) -> Ordering {
        other
            .cost
            .total_cmp(&self.cost)
            .then_with(|| other.hops.cmp(&self.hops))
            .then_with(|| other.node.cmp(&self.node))
    }
}

impl PartialOrd for DijkstraState {
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}

pub fn edge_traversal_cost(weight: f32, confidence: f32) -> f32 {
    let effective = (weight * confidence).clamp(1e-4, 1.0);
    -effective.ln()
}

impl CompressedSparseRowGraph {
    pub fn build(scope: ScopeKey, nodes: &[GraphNode], edges: &[GraphEdge]) -> Self {
        let mut node_map: BTreeMap<String, VisibilityTier> = BTreeMap::new();
        for node in nodes {
            if node.scope == scope {
                node_map.insert(node.id.clone(), node.visibility);
            }
        }
        for edge in edges {
            if edge.scope == scope {
                node_map
                    .entry(edge.from_id.clone())
                    .or_insert(edge.visibility);
                node_map.entry(edge.to_id.clone()).or_insert(edge.visibility);
            }
        }

        let mut node_ids = Vec::with_capacity(node_map.len());
        let mut node_visibility = Vec::with_capacity(node_map.len());
        let mut node_index = BTreeMap::new();
        for (idx, (id, vis)) in node_map.into_iter().enumerate() {
            node_index.insert(id.clone(), idx);
            node_ids.push(id);
            node_visibility.push(vis);
        }

        let mut adjacency: Vec<Vec<(usize, f32, f32, String, VisibilityTier)>> =
            vec![Vec::new(); node_ids.len()];
        for edge in edges {
            if edge.scope != scope {
                continue;
            }
            if let (Some(&u), Some(&v)) =
                (node_index.get(&edge.from_id), node_index.get(&edge.to_id))
            {
                adjacency[u].push((
                    v,
                    edge.weight.clamp(0.0, 1.0),
                    edge.confidence.clamp(0.0, 1.0),
                    edge.relation.clone(),
                    edge.visibility,
                ));
            }
        }

        let mut row_offsets = Vec::with_capacity(node_ids.len() + 1);
        let mut column_targets = Vec::new();
        let mut edge_weights = Vec::new();
        let mut edge_confidences = Vec::new();
        let mut edge_relations = Vec::new();
        let mut edge_visibility = Vec::new();

        row_offsets.push(0);
        for neighbors in &mut adjacency {
            neighbors.sort_by(|a, b| a.0.cmp(&b.0).then_with(|| a.3.cmp(&b.3)));
            for (target, weight, confidence, relation, vis) in neighbors.drain(..) {
                column_targets.push(target);
                edge_weights.push(weight);
                edge_confidences.push(confidence);
                edge_relations.push(relation);
                edge_visibility.push(vis);
            }
            row_offsets.push(column_targets.len());
        }

        Self {
            scope,
            node_ids,
            node_visibility,
            row_offsets,
            column_targets,
            edge_weights,
            edge_confidences,
            edge_relations,
            edge_visibility,
            node_index,
        }
    }

    pub fn node_count(&self) -> usize {
        self.node_ids.len()
    }

    pub fn edge_count(&self) -> usize {
        self.column_targets.len()
    }

    /// Policy-filtered 1-2 hop neighborhood expansion.
    pub fn neighborhood(
        &self,
        start_node: &str,
        max_hops: u8,
        viewer: &ViewerPrincipal,
    ) -> Result<NeighborhoodResult, ScopeError> {
        viewer.authorize(&self.scope, VisibilityTier::Standard)?;
        let capped_hops = max_hops.clamp(1, 2);

        let Some(&start_idx) = self.node_index.get(start_node) else {
            return Ok(NeighborhoodResult {
                start_node: start_node.to_string(),
                max_hops: capped_hops,
                nodes: Vec::new(),
                edges: Vec::new(),
            });
        };
        if !viewer.can_read_visibility(self.node_visibility[start_idx]) {
            return Ok(NeighborhoodResult {
                start_node: start_node.to_string(),
                max_hops: capped_hops,
                nodes: Vec::new(),
                edges: Vec::new(),
            });
        }

        let mut visited: BTreeSet<usize> = BTreeSet::new();
        let mut queue: VecDeque<(usize, u8)> = VecDeque::new();
        let mut out_nodes = Vec::new();
        let mut out_edges = Vec::new();

        visited.insert(start_idx);
        queue.push_back((start_idx, 0));
        out_nodes.push(self.node_ids[start_idx].clone());

        while let Some((u, depth)) = queue.pop_front() {
            if depth >= capped_hops {
                continue;
            }
            let start = self.row_offsets[u];
            let end = self.row_offsets[u + 1];
            for e_idx in start..end {
                if !viewer.can_read_visibility(self.edge_visibility[e_idx]) {
                    continue;
                }
                let v = self.column_targets[e_idx];
                if !viewer.can_read_visibility(self.node_visibility[v]) {
                    continue;
                }
                out_edges.push(NeighborhoodEdge {
                    from_id: self.node_ids[u].clone(),
                    to_id: self.node_ids[v].clone(),
                    relation: self.edge_relations[e_idx].clone(),
                    weight: self.edge_weights[e_idx],
                    confidence: self.edge_confidences[e_idx],
                    hop: depth + 1,
                });
                if visited.insert(v) {
                    out_nodes.push(self.node_ids[v].clone());
                    queue.push_back((v, depth + 1));
                }
            }
        }

        Ok(NeighborhoodResult {
            start_node: start_node.to_string(),
            max_hops: capped_hops,
            nodes: out_nodes,
            edges: out_edges,
        })
    }

    /// Policy-filtered warm-path traversal via Dijkstra (`strongest`) or BFS (`fewest`).
    pub fn find_warm_path(
        &self,
        from_node: &str,
        to_node: &str,
        mode: TraversalMode,
        max_hops: usize,
        viewer: &ViewerPrincipal,
    ) -> Result<Option<WarmPath>, ScopeError> {
        viewer.authorize(&self.scope, VisibilityTier::Standard)?;
        let Some(&src) = self.node_index.get(from_node) else {
            return Ok(None);
        };
        let Some(&dst) = self.node_index.get(to_node) else {
            return Ok(None);
        };
        if !viewer.can_read_visibility(self.node_visibility[src])
            || !viewer.can_read_visibility(self.node_visibility[dst])
        {
            return Ok(None);
        }
        if src == dst {
            return Ok(Some(WarmPath {
                mode,
                nodes: vec![self.node_ids[src].clone()],
                steps: Vec::new(),
                total_cost: 0.0,
                combined_strength: 1.0,
                hops: 0,
            }));
        }

        let hop_limit = max_hops.clamp(1, 8);
        match mode {
            TraversalMode::Strongest => Ok(self.dijkstra_strongest(src, dst, hop_limit, viewer)),
            TraversalMode::Fewest => Ok(self.bfs_fewest(src, dst, hop_limit, viewer)),
        }
    }

    fn dijkstra_strongest(
        &self,
        src: usize,
        dst: usize,
        hop_limit: usize,
        viewer: &ViewerPrincipal,
    ) -> Option<WarmPath> {
        let n = self.node_ids.len();
        let mut best_cost = vec![f32::INFINITY; n];
        let mut prev: Vec<Option<(usize, usize)>> = vec![None; n];
        let mut heap = BinaryHeap::new();

        best_cost[src] = 0.0;
        heap.push(DijkstraState {
            cost: 0.0,
            hops: 0,
            node: src,
        });

        while let Some(state) = heap.pop() {
            if state.cost > best_cost[state.node] {
                continue;
            }
            if state.node == dst {
                return Some(self.reconstruct_path(TraversalMode::Strongest, src, dst, &prev));
            }
            if state.hops >= hop_limit {
                continue;
            }
            let start = self.row_offsets[state.node];
            let end = self.row_offsets[state.node + 1];
            for e_idx in start..end {
                if !viewer.can_read_visibility(self.edge_visibility[e_idx]) {
                    continue;
                }
                let next = self.column_targets[e_idx];
                if !viewer.can_read_visibility(self.node_visibility[next]) {
                    continue;
                }
                let step = edge_traversal_cost(
                    self.edge_weights[e_idx],
                    self.edge_confidences[e_idx],
                );
                let next_cost = state.cost + step;
                if next_cost < best_cost[next] {
                    best_cost[next] = next_cost;
                    prev[next] = Some((state.node, e_idx));
                    heap.push(DijkstraState {
                        cost: next_cost,
                        hops: state.hops + 1,
                        node: next,
                    });
                }
            }
        }
        None
    }

    fn bfs_fewest(
        &self,
        src: usize,
        dst: usize,
        hop_limit: usize,
        viewer: &ViewerPrincipal,
    ) -> Option<WarmPath> {
        let n = self.node_ids.len();
        let mut visited = vec![false; n];
        let mut prev: Vec<Option<(usize, usize)>> = vec![None; n];
        let mut queue: VecDeque<(usize, usize)> = VecDeque::new();

        visited[src] = true;
        queue.push_back((src, 0));

        while let Some((u, hops)) = queue.pop_front() {
            if u == dst {
                return Some(self.reconstruct_path(TraversalMode::Fewest, src, dst, &prev));
            }
            if hops >= hop_limit {
                continue;
            }
            let start = self.row_offsets[u];
            let end = self.row_offsets[u + 1];
            let mut candidates: Vec<(usize, f32)> = (start..end)
                .filter(|&e_idx| {
                    let v = self.column_targets[e_idx];
                    !visited[v]
                        && viewer.can_read_visibility(self.edge_visibility[e_idx])
                        && viewer.can_read_visibility(self.node_visibility[v])
                })
                .map(|e_idx| {
                    let strength = self.edge_weights[e_idx] * self.edge_confidences[e_idx];
                    (e_idx, strength)
                })
                .collect();
            candidates.sort_by(|a, b| b.1.total_cmp(&a.1).then_with(|| a.0.cmp(&b.0)));

            for (e_idx, _) in candidates {
                let v = self.column_targets[e_idx];
                if !visited[v] {
                    visited[v] = true;
                    prev[v] = Some((u, e_idx));
                    queue.push_back((v, hops + 1));
                }
            }
        }
        None
    }

    fn reconstruct_path(
        &self,
        mode: TraversalMode,
        src: usize,
        dst: usize,
        prev: &[Option<(usize, usize)>],
    ) -> WarmPath {
        let mut steps_rev = Vec::new();
        let mut nodes_rev = vec![self.node_ids[dst].clone()];
        let mut cur = dst;
        let mut total_cost = 0.0_f32;
        let mut combined_strength = 1.0_f32;

        while cur != src {
            let (parent, e_idx) = prev[cur].expect("path predecessor exists");
            let w = self.edge_weights[e_idx];
            let c = self.edge_confidences[e_idx];
            let step_cost = edge_traversal_cost(w, c);
            total_cost += step_cost;
            combined_strength *= (w * c).clamp(1e-4, 1.0);
            steps_rev.push(WarmPathStep {
                from_id: self.node_ids[parent].clone(),
                to_id: self.node_ids[cur].clone(),
                relation: self.edge_relations[e_idx].clone(),
                weight: w,
                confidence: c,
                step_cost,
            });
            nodes_rev.push(self.node_ids[parent].clone());
            cur = parent;
        }
        nodes_rev.reverse();
        steps_rev.reverse();
        let hops = steps_rev.len();

        WarmPath {
            mode,
            nodes: nodes_rev,
            steps: steps_rev,
            total_cost,
            combined_strength,
            hops,
        }
    }
}

#[derive(Debug, Default, Clone)]
pub struct GraphStore {
    nodes: BTreeMap<(String, String), GraphNode>,
    edges: BTreeMap<(String, String), GraphEdge>,
}

impl GraphStore {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn export_state(&self) -> (Vec<GraphNode>, Vec<GraphEdge>) {
        (
            self.nodes.values().cloned().collect(),
            self.edges.values().cloned().collect(),
        )
    }

    pub fn restore_state(&mut self, nodes: Vec<GraphNode>, edges: Vec<GraphEdge>) {
        self.nodes.clear();
        self.edges.clear();
        for node in nodes {
            self.upsert_node(node);
        }
        for edge in edges {
            self.upsert_edge(edge);
        }
    }

    pub fn upsert_node(&mut self, node: GraphNode) {
        self.nodes
            .insert((node.scope.canonical_key(), node.id.clone()), node);
    }

    pub fn upsert_edge(&mut self, edge: GraphEdge) {
        self.edges
            .insert((edge.scope.canonical_key(), edge.id.clone()), edge);
    }

    pub fn build_csr(&self, scope: &ScopeKey) -> CompressedSparseRowGraph {
        let key = scope.canonical_key();
        let nodes: Vec<GraphNode> = self
            .nodes
            .iter()
            .filter(|((s, _), _)| s == &key)
            .map(|(_, n)| n.clone())
            .collect();
        let edges: Vec<GraphEdge> = self
            .edges
            .iter()
            .filter(|((s, _), _)| s == &key)
            .map(|(_, e)| e.clone())
            .collect();
        CompressedSparseRowGraph::build(scope.clone(), &nodes, &edges)
    }

    pub fn withdraw_by_source(&mut self, scope: &ScopeKey, source_id: &SourceId) -> usize {
        let key = scope.canonical_key();
        let before_edges = self.edges.len();
        self.edges
            .retain(|(s, _), e| !(s == &key && e.source_id.as_ref() == Some(source_id)));
        self.nodes
            .retain(|(s, _), n| !(s == &key && n.source_id.as_ref() == Some(source_id)));
        before_edges.saturating_sub(self.edges.len())
    }

    pub fn counts_for_scope(&self, scope: &ScopeKey) -> (usize, usize) {
        let key = scope.canonical_key();
        let n = self.nodes.keys().filter(|(s, _)| s == &key).count();
        let e = self.edges.keys().filter(|(s, _)| s == &key).count();
        (n, e)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::scope::{UserId, ViewerRole, WorkspaceId};

    fn fixture_graph() -> (ScopeKey, CompressedSparseRowGraph) {
        let scope = ScopeKey::workspace(WorkspaceId::new("ws_graph").unwrap());
        let nodes = vec![
            GraphNode {
                id: "alice".into(),
                scope: scope.clone(),
                entity_type: "person".into(),
                canonical_name: "Alice".into(),
                visibility: VisibilityTier::Standard,
                source_id: None,
            },
            GraphNode {
                id: "bob".into(),
                scope: scope.clone(),
                entity_type: "person".into(),
                canonical_name: "Bob".into(),
                visibility: VisibilityTier::Standard,
                source_id: None,
            },
            GraphNode {
                id: "carol".into(),
                scope: scope.clone(),
                entity_type: "person".into(),
                canonical_name: "Carol".into(),
                visibility: VisibilityTier::Standard,
                source_id: None,
            },
            GraphNode {
                id: "secret_exec".into(),
                scope: scope.clone(),
                entity_type: "person".into(),
                canonical_name: "Exec".into(),
                visibility: VisibilityTier::AdminPrivate,
                source_id: None,
            },
            GraphNode {
                id: "dave".into(),
                scope: scope.clone(),
                entity_type: "person".into(),
                canonical_name: "Dave".into(),
                visibility: VisibilityTier::Standard,
                source_id: None,
            },
        ];

        let edges = vec![
            // Direct weak path: alice -> dave (strength 0.10, cost ~2.30)
            GraphEdge {
                id: "e1".into(),
                scope: scope.clone(),
                from_id: "alice".into(),
                to_id: "dave".into(),
                relation: "mentioned".into(),
                weight: 0.2,
                confidence: 0.5,
                visibility: VisibilityTier::Standard,
                source_id: None,
            },
            // Stronger 2-hop standard path: alice -> bob -> dave (0.9 * 0.9 = 0.81, cost ~0.21)
            GraphEdge {
                id: "e2".into(),
                scope: scope.clone(),
                from_id: "alice".into(),
                to_id: "bob".into(),
                relation: "collaborates_with".into(),
                weight: 0.95,
                confidence: 0.95,
                visibility: VisibilityTier::Standard,
                source_id: None,
            },
            GraphEdge {
                id: "e3".into(),
                scope: scope.clone(),
                from_id: "bob".into(),
                to_id: "dave".into(),
                relation: "reports_to".into(),
                weight: 0.95,
                confidence: 0.95,
                visibility: VisibilityTier::Standard,
                source_id: None,
            },
            // Admin-private ultra-strong shortcut: alice -> secret_exec -> dave (1.0 * 1.0)
            GraphEdge {
                id: "e4".into(),
                scope: scope.clone(),
                from_id: "alice".into(),
                to_id: "secret_exec".into(),
                relation: "board_advisor".into(),
                weight: 1.0,
                confidence: 1.0,
                visibility: VisibilityTier::AdminPrivate,
                source_id: None,
            },
            GraphEdge {
                id: "e5".into(),
                scope: scope.clone(),
                from_id: "secret_exec".into(),
                to_id: "dave".into(),
                relation: "sponsors".into(),
                weight: 1.0,
                confidence: 1.0,
                visibility: VisibilityTier::AdminPrivate,
                source_id: None,
            },
            // 3-hop node to verify 1-2 hop neighborhood cap
            GraphEdge {
                id: "e6".into(),
                scope: scope.clone(),
                from_id: "bob".into(),
                to_id: "carol".into(),
                relation: "mentors".into(),
                weight: 0.8,
                confidence: 0.9,
                visibility: VisibilityTier::Standard,
                source_id: None,
            },
        ];
        let csr = CompressedSparseRowGraph::build(scope.clone(), &nodes, &edges);
        (scope, csr)
    }

    #[test]
    fn csr_strongest_vs_fewest_and_visibility_isolation() {
        let (_scope, csr) = fixture_graph();
        assert_eq!(csr.row_offsets.len(), csr.node_count() + 1);
        assert_eq!(csr.column_targets.len(), csr.edge_count());

        let member = ViewerPrincipal {
            user_id: UserId::new("u_member").unwrap(),
            workspace_id: Some(WorkspaceId::new("ws_graph").unwrap()),
            role: ViewerRole::Member,
            allow_admin_private: false,
        };
        let admin = ViewerPrincipal {
            user_id: UserId::new("u_admin").unwrap(),
            workspace_id: Some(WorkspaceId::new("ws_graph").unwrap()),
            role: ViewerRole::Admin,
            allow_admin_private: true,
        };

        let fewest = csr
            .find_warm_path("alice", "dave", TraversalMode::Fewest, 4, &member)
            .unwrap()
            .expect("fewest path");
        assert_eq!(fewest.nodes, vec!["alice", "dave"]);
        assert_eq!(fewest.hops, 1);

        let strongest_member = csr
            .find_warm_path("alice", "dave", TraversalMode::Strongest, 4, &member)
            .unwrap()
            .expect("strongest member path");
        assert_eq!(strongest_member.nodes, vec!["alice", "bob", "dave"]);

        let strongest_admin = csr
            .find_warm_path("alice", "dave", TraversalMode::Strongest, 4, &admin)
            .unwrap()
            .expect("strongest admin path");
        assert_eq!(strongest_admin.nodes, vec!["alice", "secret_exec", "dave"]);
        assert!(strongest_admin.total_cost < strongest_member.total_cost);

        let hood = csr.neighborhood("alice", 2, &member).unwrap();
        assert!(!hood.nodes.contains(&"secret_exec".to_string()));
        assert!(hood.nodes.contains(&"carol".to_string()));
    }
}
