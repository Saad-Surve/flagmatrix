"""README diagrams, drawn with https://diagrams.mingrammer.com/.

Regenerate (needs Graphviz):
    pip install diagrams
    cd flagmatrix/docs/diagrams && python draw.py
Writes ../images/architecture.png and ../../../crave/docs/architecture.png.
"""
from diagrams import Cluster, Diagram, Edge
from diagrams.onprem.ci import GithubActions
from diagrams.onprem.client import Users
from diagrams.onprem.compute import Server
from diagrams.onprem.database import Postgresql
from diagrams.programming.language import Java, Nodejs

GRAPH = {"fontname": "Helvetica", "fontsize": "22", "pad": "0.4", "nodesep": "0.7", "ranksep": "1.0", "bgcolor": "white"}
NODE = {"fontname": "Helvetica", "fontsize": "13"}
EDGE = {"fontname": "Helvetica", "fontsize": "11", "color": "#555555"}
GOOD = "#1a7f37"
CLUSTER = {"fontname": "Helvetica", "fontsize": "14", "bgcolor": "#f6f8fa", "pencolor": "#d0d7de", "style": "rounded"}

with Diagram("", filename="../images/architecture", outformat="png", show=False, direction="LR",
             graph_attr={**GRAPH, "splines": "spline", "ranksep": "1.3"}, node_attr=NODE, edge_attr=EDGE):
    with Cluster("you", graph_attr=CLUSTER):
        team = Users("Product, QA\nStudio")
        ci = GithubActions("CI\nflagmatrix check")

    with Cluster("flagmatrix  ·  one Docker image", graph_attr=CLUSTER):
        studio = Nodejs("Studio + runner :4000\none browser per version")
        shim = Java("Safe Shim :4001")

    with Cluster("your stack", graph_attr=CLUSTER):
        app = Server("Your app")
        flagsmith = Postgresql("Flagsmith")

    [team, ci] >> studio
    studio >> Edge(label="replays the flow\nin every version") >> app
    app >> Edge(label="flag requests\n(test versions only)") >> shim
    shim >> Edge(label="forced variants,\nnothing stored", color=GOOD) >> flagsmith
    studio >> Edge(label="reads flags · verifies\n0 test data stored", color=GOOD, style="dashed") >> flagsmith

with Diagram("", filename="../../../crave/docs/architecture", outformat="png", show=False, direction="LR",
             graph_attr={**GRAPH, "splines": "spline", "ranksep": "1.2"}, node_attr=NODE, edge_attr=EDGE):
    browser = Users("Customer, or a\nFlagMatrix test browser")
    with Cluster("Crave", graph_attr=CLUSTER):
        web = Nodejs("crave-web :3000\nNode SSR + browser SDK")
        pricing = Java("crave-pricing :8080\nJava pricing service")
    with Cluster("FlagMatrix", graph_attr=CLUSTER):
        studio = Nodejs("Studio :4000")
        shim = Java("Safe Shim :4001")
    flagsmith = Postgresql("Flagsmith :8000")

    browser >> web
    web >> Edge(label="POST /quote\nidentity fm:<slot>:<user>") >> pricing
    web >> Edge(label="flagsmith-nodejs") >> shim
    pricing >> Edge(label="flagsmith-java-client") >> shim
    browser >> Edge(label="browser SDK: exposure,\norder_placed", style="dashed") >> flagsmith
    shim >> flagsmith
    studio >> Edge(label="admin API + webhook", style="dashed") >> flagsmith
