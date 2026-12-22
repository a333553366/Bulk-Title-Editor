import { useState, useEffect, useMemo } from "react";
import {
  useLoaderData,
  useActionData,
  useSubmit,
  useNavigation,
} from "react-router";
import {
  Page,
  Layout,
  Card,
  BlockStack,
  InlineStack,
  Text,
  TextField,
  Select,
  Checkbox,
  Button,
  Banner,
  Badge,
  Divider,
  Box,
  Thumbnail,
} from "@shopify/polaris";
import { authenticate } from "../shopify.server";

// ================= 后端：拉取商品列表 =================
export const loader = async ({ request }) => {
  const { admin } = await authenticate.admin(request);
  const url = new URL(request.url);
  const searchQuery = url.searchParams.get("q")?.trim() || "";

  let products = [];
  try {
    const response = await admin.graphql(
      `#graphql
      query GetProductsForBulkEdit($query: String) {
        products(first: 50, query: $query, sortKey: UPDATED_AT, reverse: true) {
          edges {
            node {
              id
              title
              status
              handle
              featuredMedia {
                preview {
                  image {
                    url
                  }
                }
              }
            }
          }
        }
      }`,
      {
        variables: {
          query: searchQuery ? `title:*${searchQuery}*` : null,
        },
      }
    );

    const result = await response.json();
    const edges = result?.data?.products?.edges || [];
    products = edges.map(({ node }) => ({
      id: node.id,
      title: node.title,
      status: node.status,
      handle: node.handle,
      image: node.featuredMedia?.preview?.image?.url || "",
    }));
  } catch (error) {
    console.error("Failed to fetch products:", error);
  }

  return { products, searchQuery };
};

// ================= 后端：批量更新商品标题 =================
export const action = async ({ request }) => {
  const { admin } = await authenticate.admin(request);

  try {
    const formData = await request.formData();
    const rawUpdates = formData.get("updates");
    const updates = JSON.parse(rawUpdates || "[]");

    if (!Array.isArray(updates) || updates.length === 0) {
      return { ok: false, error: "No products selected for update." };
    }

    let successCount = 0;
    const errors = [];

    for (const item of updates) {
      const cleanTitle = (item.title || "").trim();
      if (!item.id || !cleanTitle) {
        errors.push(`Skipped invalid/empty title for: ${item.oldTitle || item.id}`);
        continue;
      }

      const res = await admin.graphql(
        `#graphql
        mutation UpdateProductTitle($product: ProductUpdateInput!) {
          productUpdate(product: $product) {
            product {
              id
              title
            }
            userErrors {
              field
              message
            }
          }
        }`,
        {
          variables: {
            product: {
              id: item.id,
              title: cleanTitle,
            },
          },
        }
      );

      const data = await res.json();
      const userErrors = data?.data?.productUpdate?.userErrors || [];

      if (userErrors.length > 0) {
        errors.push(`${item.oldTitle}: ${userErrors[0].message}`);
      } else {
        successCount += 1;
      }
    }

    return {
      ok: errors.length === 0,
      successCount,
      failedCount: errors.length,
      error: errors.length > 0 ? errors.slice(0, 3).join(" | ") : null,
    };
  } catch (error) {
    console.error("Bulk title update failed:", error);
    return {
      ok: false,
      error: "Unexpected error while updating titles. Please try again.",
    };
  }
};

// ================= 工具函数：计算预览新标题 =================
function computeNewTitle(original, rule) {
  const {
    mode,
    prefix,
    suffix,
    removeText,
    findText,
    replaceText,
    caseSensitive,
    caseType,
  } = rule;
  let result = original;

  if (mode === "prefix") {
    result = `${prefix}${original}`;
  } else if (mode === "suffix") {
    result = `${original}${suffix}`;
  } else if (mode === "remove") {
    if (removeText) {
      const escaped = removeText.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const regex = new RegExp(escaped, caseSensitive ? "g" : "gi");
      result = original.replace(regex, "").replace(/\s{2,}/g, " ");
    }
  } else if (mode === "replace") {
    if (findText) {
      const escaped = findText.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const regex = new RegExp(escaped, caseSensitive ? "g" : "gi");
      result = original.replace(regex, replaceText);
    }
  } else if (mode === "case") {
    if (caseType === "upper") {
      result = original.toUpperCase();
    } else if (caseType === "lower") {
      result = original.toLowerCase();
    } else if (caseType === "title") {
      result = original.replace(
        /\w\S*/g,
        (txt) => txt.charAt(0).toUpperCase() + txt.slice(1).toLowerCase()
      );
    }
  }

  return result.trim();
}

// ================= 前端：管理后台界面 =================
export default function BulkTitleEditor() {
  const { products, searchQuery } = useLoaderData();
  const actionData = useActionData();
  const submit = useSubmit();
  const navigation = useNavigation();

  const isUpdating = navigation.state === "submitting";

  const [searchInput, setSearchInput] = useState(searchQuery);
  const [selectedIds, setSelectedIds] = useState([]);
  const [showBanner, setShowBanner] = useState(false);

  const [rule, setRule] = useState({
    mode: "prefix", // prefix | suffix | remove | replace | case
    prefix: "",
    suffix: "",
    removeText: "",
    findText: "",
    replaceText: "",
    caseSensitive: false,
    caseType: "title",
  });

  useEffect(() => {
    if (actionData) {
      setShowBanner(true);
      if (actionData.ok) {
        setSelectedIds([]);
      }
    }
  }, [actionData]);

  // 计算每个商品的预览结果
  const previewRows = useMemo(() => {
    return products.map((p) => {
      const newTitle = computeNewTitle(p.title, rule);
      const changed = newTitle !== p.title && newTitle.length > 0;
      return { ...p, newTitle, changed };
    });
  }, [products, rule]);

  // 实际会被提交的改动列表（已勾选且标题确实有变化）
  const pendingUpdates = useMemo(() => {
    return previewRows
      .filter((row) => selectedIds.includes(row.id) && row.changed)
      .map((row) => ({
        id: row.id,
        oldTitle: row.title,
        title: row.newTitle,
      }));
  }, [previewRows, selectedIds]);

  const allSelected =
    products.length > 0 && selectedIds.length === products.length;

  const toggleSelectAll = (checked) => {
    setSelectedIds(checked ? products.map((p) => p.id) : []);
  };

  const toggleSelectOne = (id, checked) => {
    setSelectedIds((prev) =>
      checked ? [...prev, id] : prev.filter((item) => item !== id)
    );
  };

  const handleSearch = () => {
    submit({ q: searchInput }, { method: "get" });
  };

  const handleApply = () => {
    if (pendingUpdates.length === 0) return;
    setShowBanner(false);
    submit(
      { updates: JSON.stringify(pendingUpdates) },
      { method: "post" }
    );
  };

  return (
    <Page
      title="Bulk Title Editor"
      subtitle="Safely preview and bulk edit product titles in seconds"
      primaryAction={{
        content: isUpdating
          ? "Updating..."
          : `Apply to ${pendingUpdates.length} product(s)`,
        onAction: handleApply,
        loading: isUpdating,
        disabled: pendingUpdates.length === 0,
      }}
    >
      <BlockStack gap="500">
        {showBanner && actionData?.ok && (
          <Banner
            title={`Successfully updated ${actionData.successCount} product title(s)`}
            tone="success"
            onDismiss={() => setShowBanner(false)}
          >
            <p>Only product titles were modified. All other product data remains unchanged.</p>
          </Banner>
        )}

        {showBanner && actionData?.ok === false && (
          <Banner
            title="Update completed with issues"
            tone="critical"
            onDismiss={() => setShowBanner(false)}
          >
            <p>
              {actionData.successCount > 0
                ? `Updated ${actionData.successCount}, failed ${actionData.failedCount}. `
                : ""}
              {actionData.error}
            </p>
          </Banner>
        )}

        <Layout>
          {/* 左侧：批量规则配置 */}
          <Layout.Section variant="oneThird">
            <Card>
              <BlockStack gap="400">
                <Text as="h2" variant="headingMd">
                  1. Edit Rule
                </Text>

                <Select
                  label="Action type"
                  options={[
                    { label: "Add prefix (before title)", value: "prefix" },
                    { label: "Add suffix (after title)", value: "suffix" },
                    { label: "Remove text from title", value: "remove" },
                    { label: "Find and replace text", value: "replace" },
                    { label: "Change letter case", value: "case" },
                  ]}
                  value={rule.mode}
                  onChange={(val) => setRule((prev) => ({ ...prev, mode: val }))}
                />

                {rule.mode === "prefix" && (
                  <TextField
                    label="Prefix text"
                    value={rule.prefix}
                    onChange={(val) => setRule((prev) => ({ ...prev, prefix: val }))}
                    placeholder="e.g. [Summer Sale] "
                    helpText="Include a trailing space if needed."
                    autoComplete="off"
                  />
                )}

                {rule.mode === "suffix" && (
                  <TextField
                    label="Suffix text"
                    value={rule.suffix}
                    onChange={(val) => setRule((prev) => ({ ...prev, suffix: val }))}
                    placeholder="e.g.  - Free Shipping"
                    helpText="Include a leading space if needed."
                    autoComplete="off"
                  />
                )}

                {rule.mode === "remove" && (
                  <>
                    <TextField
                      label="Text to remove"
                      value={rule.removeText}
                      onChange={(val) =>
                        setRule((prev) => ({ ...prev, removeText: val }))
                      }
                      placeholder="e.g. [Sale] or 2025"
                      helpText="Removes all matching occurrences and cleans up extra spaces."
                      autoComplete="off"
                    />
                    <Checkbox
                      label="Case-sensitive match"
                      checked={rule.caseSensitive}
                      onChange={(val) =>
                        setRule((prev) => ({ ...prev, caseSensitive: val }))
                      }
                    />
                  </>
                )}

                {rule.mode === "replace" && (
                  <>
                    <TextField
                      label="Find text"
                      value={rule.findText}
                      onChange={(val) =>
                        setRule((prev) => ({ ...prev, findText: val }))
                      }
                      placeholder="e.g. 2025"
                      autoComplete="off"
                    />
                    <TextField
                      label="Replace with"
                      value={rule.replaceText}
                      onChange={(val) =>
                        setRule((prev) => ({ ...prev, replaceText: val }))
                      }
                      placeholder="e.g. 2026"
                      autoComplete="off"
                    />
                    <Checkbox
                      label="Case-sensitive match"
                      checked={rule.caseSensitive}
                      onChange={(val) =>
                        setRule((prev) => ({ ...prev, caseSensitive: val }))
                      }
                    />
                  </>
                )}

                {rule.mode === "case" && (
                  <Select
                    label="Target case"
                    options={[
                      { label: "Title Case (Each Word Capitalized)", value: "title" },
                      { label: "UPPERCASE", value: "upper" },
                      { label: "lowercase", value: "lower" },
                    ]}
                    value={rule.caseType}
                    onChange={(val) =>
                      setRule((prev) => ({ ...prev, caseType: val }))
                    }
                  />
                )}

                <Divider />

                <BlockStack gap="200">
                  <Text as="p" variant="bodySm" tone="subdued">
                    Selected: <strong>{selectedIds.length}</strong> / {products.length} products
                  </Text>
                  <Text as="p" variant="bodySm" tone="subdued">
                    Ready to update: <strong>{pendingUpdates.length}</strong> product(s)
                  </Text>
                </BlockStack>
              </BlockStack>
            </Card>
          </Layout.Section>

          {/* 右侧：商品选择与实时预览 */}
          <Layout.Section>
            <Card>
              <BlockStack gap="400">
                <InlineStack align="space-between" blockAlign="center">
                  <Text as="h2" variant="headingMd">
                    2. Select Products &amp; Preview
                  </Text>
                  <Checkbox
                    label="Select all"
                    checked={allSelected}
                    onChange={toggleSelectAll}
                  />
                </InlineStack>

                <InlineStack gap="200" blockAlign="end">
                  <Box width="100%">
                    <TextField
                      label="Search products by title"
                      labelHidden
                      value={searchInput}
                      onChange={setSearchInput}
                      placeholder="Search product title..."
                      autoComplete="off"
                    />
                  </Box>
                  <Button onClick={handleSearch}>Search</Button>
                </InlineStack>

                <Divider />

                {previewRows.length === 0 ? (
                  <Text as="p" tone="subdued">
                    No products found.
                  </Text>
                ) : (
                  <BlockStack gap="300">
                    {previewRows.map((row) => {
                      const isChecked = selectedIds.includes(row.id);
                      return (
                        <Box
                          key={row.id}
                          padding="300"
                          borderWidth="025"
                          borderColor={isChecked ? "border-emphasis" : "border"}
                          borderRadius="200"
                          background={isChecked ? "bg-surface-secondary" : "bg-surface"}
                        >
                          <InlineStack gap="300" blockAlign="center" wrap={false}>
                            <Checkbox
                              label=""
                              labelHidden
                              checked={isChecked}
                              onChange={(val) => toggleSelectOne(row.id, val)}
                            />
                            <Thumbnail
                              source={
                                row.image ||
                                "https://cdn.shopify.com/s/files/1/0533/2089/files/placeholder-images-image_large.png"
                              }
                              alt={row.title}
                              size="small"
                            />
                            <BlockStack gap="100">
                              <InlineStack gap="200" blockAlign="center">
                                <Text as="span" variant="bodyMd" fontWeight="semibold">
                                  {row.title}
                                </Text>
                                <Badge
                                  tone={row.status === "ACTIVE" ? "success" : "subdued"}
                                >
                                  {row.status}
                                </Badge>
                              </InlineStack>

                              {row.changed ? (
                                <Text as="span" variant="bodySm" tone="success">
                                  &rarr; {row.newTitle}
                                </Text>
                              ) : (
                                <Text as="span" variant="bodySm" tone="subdued">
                                  No change with current rule
                                </Text>
                              )}
                            </BlockStack>
                          </InlineStack>
                        </Box>
                      );
                    })}
                  </BlockStack>
                )}
              </BlockStack>
            </Card>
          </Layout.Section>
        </Layout>
      </BlockStack>
    </Page>
  );
}
